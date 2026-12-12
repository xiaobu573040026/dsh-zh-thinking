/**
 * dsh-zh-thinking — 强制模型用中文思考（reasoning / CoT）。
 *
 * 与"只写提示词"的插件的区别：提示词只是第一道便宜的闸门；真正的强制发生在
 * `llm/stream` waterfall 上。每次模型调用，我们先**扣住**开头的少量 chunk 不往
 * 下游发，攒够证据后判断这段 reasoning 的语言：
 *
 *   - 中文 → 立刻放行，下游看到的流和没有本插件时逐 chunk 相同；
 *   - 英文 → 整段丢弃（abort 这次上游流），带上一条硬指令**重新发一次请求**，
 *            只把重采样后的流透传给下游；
 *   - 判不出来 / 已经用满预算 → 放行（fail-open），绝不吞掉模型的回答。
 *
 * 依据：dsh-zh-yayan 的实测（n=190/74）——首句中文时整段被英文主导只有 1.1%，
 * 首句英文时整段英文主导高达 81.1%，所以"首句"是唯一强预测因子，重采样只需
 * 拦住开头。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AsyncLocalStorage } from "node:async_hooks";
import { classify, analyze, RETRY_HINT, retryHint, fullVerdict, fullStats, whyCode, headCode } from "./judge.js";
import { mountApi } from "./api.js";

export const name = "zh-thinking";

const PKG_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SKIP = Symbol.for("dsh-zh-thinking.re-entry");
const als = new AsyncLocalStorage();
const applied = new WeakSet();

/**
 * 宿主 systemPrompt 的 SECTION_ORDERS 上界（dsh 0.2.2-rc.3 实测 = 10200）。
 * 出处：dsh-zh-yayan/index.js:388 HOST_SECTION_MAX_FALLBACK = 10200，
 * 它用 registry.getSectionOrder("DEPLOYMENT_PERSONA_SUFFIX") 运行时探测同一个值。
 */
const HOST_SECTION_MAX_FALLBACK = 10200;
/**
 * 本插件 section 的兜底 order。
 *
 * v0.10.0 之前硬编码 10250 —— 只比宿主上界高 50。宿主一旦把自己的 persona 后缀上调
 * （或新增更靠后的段），我们的规则就静默排到它前面，变成「不是最后一句」的提示词，
 * recency 打折且没有任何报错。现在改成 max(兜底, 宿主上界 + 1000)，与 yayan 的 tail 锚同策略。
 */
const SECTION_ORDER_FALLBACK = 11200;

/**
 * 探测宿主中央分配的 order 上界；方法缺失或抛错时回退到实测常量。
 * 照抄 dsh-zh-yayan/index.js:406-414 的 probeHostOrder：先确认方法存在、再 call、
 * 最后 Number.isFinite 校验，任何一步失败都返回 fallback，绝不把异常抛给插件加载。
 */
function probeHostOrder(registry, method, key, fallback) {
  try {
    const fn = registry?.[method];
    if (typeof fn !== "function") return fallback;
    const value = fn.call(registry, key);
    return Number.isFinite(value) ? Math.max(value, fallback) : fallback;
  } catch {
    return fallback;
  }
}

/** 本节 order：宿主上界 + 1000，与兜底取大。 */
function resolveSectionOrder(sctx, ctx) {
  const registry = sctx?.systemPrompt ?? ctx?.systemPrompt ?? null;
  const hostMax = probeHostOrder(registry, "getSectionOrder", "DEPLOYMENT_PERSONA_SUFFIX", HOST_SECTION_MAX_FALLBACK);
  return Math.max(SECTION_ORDER_FALLBACK, hostMax + 1000);
}

/** 系统提示词小节：先花 100 来个字符，把首句拉成中文，能省掉绝大多数重采样。 */
export const PROMPT_SECTION =
  "【思考语言】reasoning 必须全程使用简体中文：从第一个字符起就是中文，禁止以 " +
  "Let me / I need / The user / We should / First / Looking at / The task 之类英文起句，" +
  "也不要先写英文草稿再翻译。代码、命令、标识符、文件名、专有名词保持原样。\n" +
  "正确的开头长这样（照这个形态写）：\n" +
  "  · 先把涉及到的三个文件读一遍，确认默认值实际落在哪一处。\n" +
  "  · 这个报错来自参数形态，先查调用方是不是少传了一个字段。\n" +
  "（dsh-zh-thinking 会抽样校验：开头若判为英文，该次回复会被整段丢弃并重新采样。）";

export const DEFAULTS = {
  enabled: true,
  /** 注入中文思考小节（便宜的第一道闸门）。 */
  prompt: true,
  /** 在 llm/stream 上做强制校验。关掉 = 退化成纯提示词插件。 */
  gate: true,
  /** 攒多少个"干净字符"仍无结论就放行。 */
  probeChars: 256,
  /** 窗口内出现多少个汉字即判定为中文思考。 */
  minHan: 3,
  /** 总尝试次数（含第一次）。1 = 不重采样。 */
  maxAttempts: 2,
  /** 这些 purpose 的调用不校验（例如后台压缩、标题）。 */
  skipPurposes: [],
  /** 每次判定/重采样都追加一行 JSONL 到 <state>/events.jsonl。 */
  log: true,
  /** 覆盖状态目录（默认 <包目录>/.state）。 */
  stateDir: "",
  /** 客户端：自动把每条 reasoning  unfolded（展开）。 */
  autoExpand: false, // v0.7.2 默认关闭：避免与其他思考处理插件冲突；面板可开
  /** 展开范围：all = 历史与实时都展开；live = 只展开正在生成的；off = 不自动展开。 */
  expandMode: "auto",
  /** 连续多少次判死（gave-up）后进入冷却，避免顽固模型每轮都翻倍烧 token。 */
  breaker: 3,
  /** 冷却时长（毫秒），冷却期内不重采样，直接放行。 */
  cooldownMs: 10 * 60 * 1000,
  keepDroppedSample: false, // v0.7.4：true 时把被丢弃思考的全文（≤4096 字符）存进事件，供面板查看
  fullScan: true, // v0.8.0：全文终审 —— 中文判出后继续扣到 reasoning 块尾，对全文做语言占比判定；拦"中文开头英文正文"
  cjkRatio: 0.25, // v0.8.0：中文密度阈值（窗口/全文内汉字占比低于此值不认中文），0 = 关闭密度防线
  scanKeep: 16384, // v0.8.0：全文终审的累计上限（字符）
  /** v0.5.0：斜杠命令 /zh-thinking 的开关（注册到 host commands 服务）。 */
  command: true,
  /**
   * v0.12.0：被丢弃的英文思考**不要原样落盘**（M1）。
   *
   * 为什么（COMPARE.md §1.4 D1）：DSH 会把历史 reasoning 原样发回模型。gave-up / cooldown
   * 两条路径把英文思考原样交给下游 ⇒ 它进了会话历史 ⇒ **下一轮模型看到「英文思考是被接受的范例」**。
   * 13.9 天实测累计 2,139,123 字符（占全部被判英文的 44.4%）—— 我们在给自己造反例。
   *
   * 现在为 true 时：这两条路径把 reasoning-delta 丢掉、把 block-end 的正文换成一句摘要，
   * 内容是「[已省略 N 字符英文思考]」。用户在面板里仍能看到「这里被省略了多少」，
   * 但模型下一轮不会再读到那段英文。
   *
   * 默认 false：这是行为变更（会改变会话历史里能看到的内容），先给开关，真机验证渲染没问题再考虑默认开。
   */
  truncateDropped: false,
  /**
   * v0.13.0（D4）：放行之后继续**旁路监视**后续 reasoning 块。
   *
   * 问题：`probe()` 在第一个 reasoning 块结束后就 return 并放行，之后 `drain()` 原样透传。
   * 于是「首段中文、第二段转英文」的思考**全放行**且**完全不可见** —— 没有任何事件说明漏了。
   *
   * 现在为 true（默认）时，放行路径改用 `drainWatching`：仍然原样透传（不改行为、不加延迟），
   * 但会把后续每个 reasoning 块在块尾判一次；判成英文就记一条 `late-latin` 事件。
   * 这样「漏了多少」变成可度量的事，再决定要不要为此付扣留延迟。
   */
  watchLateBlocks: true,
  /**
   * v0.13.0（真 A/B）：两条臂交替用的 probeChars。形如 [192, 256]，默认 null = 关。
   *
   * 为什么能 A/B 的只有它：cjkRatio 在 v0.11.0 已退役；truncateDropped 会让用户看到的
   * 内容在两次调用之间抖动，不适合在真实会话里交替。probeChars 只影响「判定前攒多少字符」，
   * 行为差异小、可回滚，是唯一适合长期对跑的参数。
   *
   * 分流按调用序号奇偶（llm/stream 拿不到稳定的会话 id），事件带 arm 字段，
   * 统计时按 arm 分组比较 retry 率与 discarded。
   */
  abProbeChars: null,
  /**
   * v0.10.0：观察模式。true 时判定照跑（同样的 compute、同样的字段），
   * 但**不丢弃、不重采样、不计熔断**，只把「本该丢弃什么」记成 kind:"dry-run" 事件。
   *
   * 动机（COMPARE.md 附录 I5 #2）：生态里 16/80 家有 dryRun，我们 0 家。
   * 没有它，任何判据改动的风险都直接落在用户身上 —— v0.9.0 的标定只能靠离线回放，
   * 而回放永远无法替代真实流量。开它就能拿一周真实流量评估命中率/误杀率再决定。
   */
  dryRun: false,
};

function logger(ctx) {
  return ctx?.logger ?? null;
}

/**
 * 状态目录：默认落在**包目录**的 `.state`，用 `DSH_ZH_THINKING_STATE` 或配置里的
 * `stateDir` 覆盖。
 *
 * 为什么不按 profile 目录推：宿主主进程不带 `DSH_PROFILE_DIR`（桌面版实测没有，
 * 只有工具子进程才有），而 `DSH_HOME`/`DSH_PROFILE` 也不保证存在 —— 靠 env 猜目录
 * 会让状态在"某个环境"悄悄换位置。包目录在 `link:` 安装时本来就是项目目录，
 * 稳定且可复现；只有 `file:` 拷贝安装才会被 pnpm 重装清掉，那种情况请显式设 stateDir。
 */
function defaultStateDir() {
  const fromEnv = process.env.DSH_ZH_THINKING_STATE;
  if (fromEnv) return fromEnv;
  return path.join(PKG_ROOT, ".state");
}

function loadConfig(ctx, raw) {
  let fromFile = {};
  const stateDir = String((raw && raw.stateDir) || defaultStateDir());
  const file = path.join(stateDir, "config.json");
  try {
    fromFile = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!fromFile || typeof fromFile !== "object") fromFile = {};
  } catch (error) {
    if (error?.code !== "ENOENT") {
      logger(ctx)?.warn?.(`zh-thinking: 忽略无法解析的配置 ${file}: ${error?.message}`);
    }
    fromFile = {};
  }
  // 优先级：内置默认 < profile patch 里写的 config < 面板保存的 <state>/config.json。
  // 面板必须能覆盖 profile，否则 UI 上的开关重启后会被 patch 里的默认值按回去。
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}), ...fromFile };
  cfg.stateDir = String(cfg.stateDir || stateDir);
  cfg.probeChars = clamp(cfg.probeChars, 16, 4096, DEFAULTS.probeChars);
  cfg.cjkRatio = clampFloat(cfg.cjkRatio, 0, 0.9, DEFAULTS.cjkRatio); // v0.8.0
  cfg.scanKeep = clamp(cfg.scanKeep, 2048, 65536, DEFAULTS.scanKeep); // v0.8.0
  cfg.fullScan = cfg.fullScan !== false; // v0.8.0：默认开，显式 false 关
  cfg.dryRun = cfg.dryRun === true; // v0.10.0：只有显式 true 才进入观察模式（默认绝不放宽闸门）
  cfg.truncateDropped = cfg.truncateDropped === true; // v0.12.0：显式 true 才改写落盘形态
  cfg.watchLateBlocks = cfg.watchLateBlocks !== false; // v0.13.0：默认开（只记账，不改行为）
  // v0.13.0：三重逃生开关（P3）。插件一旦加载失败，面板与斜杠命令会一起失效 ——
  // 那时唯一还能用的就是环境变量与文件哨兵，不必去改 profile 的 patch。
  //   ① enabled:false（配置） ② DSH_ZH_THINKING_OFF=1（环境变量） ③ <stateDir>/off（文件哨兵）
  const offByEnv = process.env.DSH_ZH_THINKING_OFF === "1" || process.env.DSH_ZH_THINKING_OFF === "true";
  let offByFile = false;
  try {
    offByFile = fs.existsSync(path.join(cfg.stateDir, "off"));
  } catch {
    offByFile = false;
  }
  cfg.enabled = cfg.enabled !== false && !offByEnv && !offByFile;
  cfg.offReason = offByEnv ? "env" : offByFile ? "file" : cfg.enabled === false ? "config" : "";
  cfg.minHan = clamp(cfg.minHan, 1, 64, DEFAULTS.minHan);
  cfg.maxAttempts = clamp(cfg.maxAttempts, 1, 4, DEFAULTS.maxAttempts);
  cfg.breaker = clamp(cfg.breaker, 1, 50, DEFAULTS.breaker);
  cfg.cooldownMs = clamp(cfg.cooldownMs, 60_000, 86_400_000, DEFAULTS.cooldownMs);
  cfg.skipPurposes = Array.isArray(cfg.skipPurposes) ? cfg.skipPurposes.map(String) : [];
  return cfg;
}

function clamp(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.trunc(n)));
}

function clampFloat(value, lo, hi, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

/**
 * 面板里改的开关要立刻生效，而不是等重启宿主：每 1 秒最多重读一次
 * `<state>/config.json`，把结果原地合并进 cfg（所有闭包引用随之更新）。
 * `stateDir` 不参与热更新 —— 换目录属于重启级别的改动。
 */
function makeRefresher(ctx, cfg, raw) {
  let last = 0;
  return function refresh() {
    const now = Date.now();
    if (now - last < 1000) return;
    last = now;
    try {
      const next = loadConfig(ctx, raw);
      next.stateDir = cfg.stateDir;
      Object.assign(cfg, next);
    } catch {
      // 读不到 / 解析失败就沿用上一份配置，闸门不该因此改变行为。
    }
  };
}

function makeSink(cfg) {
  let dirReady = false;
  const file = path.join(cfg.stateDir, "events.jsonl");
  return function record(event) {
    if (!cfg.log) return;
    try {
      if (!dirReady) {
        fs.mkdirSync(cfg.stateDir, { recursive: true });
        dirReady = true;
      }
      fs.appendFileSync(file, `${JSON.stringify({ t: new Date().toISOString(), ...event })}\n`);
    } catch {
      /* 统计永远不配中断模型调用 */
    }
  };
}

/** 打开一次尝试的底层 chunk 流（同步返回 AsyncIterable；少数实现返回 Promise）。 */
function openFirst(next) {
  return next();
}

/** v0.7.4：keepDroppedSample 开启时返回携带全文样本的对象（≤4096 字符），否则空对象。 */
function fullSampleOf(cfg, text) {
  if (cfg?.keepDroppedSample !== true) return {};
  return { droppedSample: String(text ?? "").slice(0, 4096) };
}

function openRetry(llm, options, cfg, attempt, sample, stage = "head") {
  const clone = {
    ...options,
    // v0.7.3：带上被丢弃思考的具体开头样本，针对性反馈比泛泛禁令更有效。
    system: joinSystem(options?.system, retryHint(sample, stage)),
    [SKIP]: true,
  };
  // 两道防护：ALS 标记挡住同步重入，SKIP 符号挡住克隆体再被判一次。
  return als.run({ skip: true }, () => llm.stream(clone));
}

function joinSystem(system, hint) {
  const base = typeof system === "string" ? system : "";
  if (!base) return hint;
  if (base.includes(hint)) return base;
  return `${base}\n\n${hint}`;
}

async function asIterator(streamLike) {
  const stream = typeof streamLike?.then === "function" ? await streamLike : streamLike;
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
    throw new TypeError("zh-thinking: llm/stream listener got a value without Symbol.asyncIterator");
  }
  return stream[Symbol.asyncIterator]();
}

async function closeQuietly(iter) {
  try {
    await iter?.return?.();
  } catch {
    /* 丢弃中的上游可能已经关闭 */
  }
}

function reasoningOf(chunk) {
  if (!chunk || typeof chunk !== "object") return null;
  if (chunk.type === "reasoning-delta" && typeof chunk.text === "string") return chunk.text;
  return null;
}

/**
 * 把开头的 chunk 攒在手里，直到能判定语言、或者必须让位给可见输出。
 * 返回的 buffered 一定要按原顺序交给下游。
 */
async function probe(iter, cfg, reasoningIndexes) {
  const buffered = [];
  // v0.7.0：判定只看开头（A-070 首句主导），probe 只攒开头样本，避免超长思考流
  // （如以长代码块开头）把 text 无限累积，造成 O(n²) 字符串拼接 + 全量 stripNoise。
  // 上限 ≥ cfg.probeChars，保证"cleanLength ≥ probeChars 才判 exhausted"的判定路径可达；
  // 超过上限仍判不出 → 按"宁放行不误杀"release。完整丢弃量走 dropped 计数（O(1)）。
  const SAMPLE_KEEP = Math.max(2048, cfg.probeChars ?? 64);
  // v0.8.0：fullScan 时累计上限提升到 scanKeep，块尾对全文终审。
  const SCAN_KEEP = cfg.fullScan ? Math.max(SAMPLE_KEEP, cfg.scanKeep ?? 16384) : SAMPLE_KEEP;
  let pendingFull = false;
  let text = "";
  let dropped = 0;
  let sawReasoning = false;
  const out = (verdict, stage = "head") => ({ buffered, text, dropped, sawReasoning, verdict, stage });
  // v0.8.0：所有"到此为止"的返回点统一走这里 —— fullScan 挂起时先做全文终审。
  const finishOut = () => {
    if (pendingFull) {
      if (!text) return out("done", "full"); // 空思考：交给 bind 的 empty-reasoning 分类
      const fs1 = fullStats(text, cfg); // v0.8.1：判定+诊断一起拿，fullWhy 随事件落盘
      return { ...out(fs1.verdict === "latin" ? "latin" : "cjk", "full"), fullWhy: fs1 };
    }
    return out(verdictish(text, cfg));
  };
  for (;;) {
    const step = await iter.next();
    if (step.done) return finishOut();
    const chunk = step.value;
    buffered.push(chunk);

    if (chunk?.type === "block-start") {
      if (chunk.blockType === "reasoning") {
        reasoningIndexes.add(chunk.index);
        sawReasoning = true;
        continue;
      }
      // 第一个块就不是 reasoning：这条路由根本没开思考，放行。
      return finishOut();
    }

    const delta = reasoningOf(chunk);
    if (delta !== null) {
      sawReasoning = true;
      dropped += delta.length;
      if (text.length < SCAN_KEEP) text = (text + delta).slice(0, SCAN_KEEP);
      if (pendingFull) continue; // v0.8.0：已判中文，等块尾终审（跳过逐段 classify 防 O(n²)）
      const verdict = classify(text, cfg);
      if (verdict === "pending") continue;
      if (verdict === "cjk" && cfg.fullScan) {
        pendingFull = true; // v0.8.0：中文判出但不放行，扣到 reasoning 块尾做全文终审
        continue;
      }
      return out(verdict);
    }

    if (chunk?.type === "block-end") {
      if (reasoningIndexes.has(chunk.index)) {
        if (pendingFull) {
          // v0.8.0：全文终审 —— 此刻整段思考都在 buffered，text 块尚未流出，判死可整段替换无残缺。
          if (!text) return out("done", "full");
          const fs2 = fullStats(text, cfg); // v0.8.1：带诊断
          return { ...out(fs2.verdict === "latin" ? "latin" : "cjk", "full"), fullWhy: fs2 };
        }
        // reasoning 段结束了还没判出来。
        // v0.9.0 修法 D：不能直接按"判不出"放行 —— 块尾此时全文已知，交给 fullStats 复核。
        // 否则 probeChars 加大后，「中文开头 + 英文正文」的短块会一直 pending 而被漏网
        // （v0.8.6 的 test/v080.test.mjs 两条用例正是这样挂的）。
        const verdict = classify(text, cfg);
        if (verdict === "latin") return out("latin");
        const fsTail = fullStats(text, cfg); // fullStats 自带 cleanLength<64 → release，极短块仍放行
        return { ...out(fsTail.verdict === "latin" ? "latin" : "release", "full-tail"), fullWhy: fsTail };
      }
      return finishOut();
    }

    if (chunk?.type === "usage" || chunk?.type === "finish") {
      return finishOut();
    }

    // 任何未识别的块都当作"可见输出"：不许再扣着。
    return finishOut();
  }
}

/**
 * v0.12.0（M1）：把「被判英文、最终仍要落盘」的那一段改写成摘要。
 *
 * 只做两件事：丢掉 reasoning-delta；把对应 reasoning 块 block-end 的正文换成一句摘要。
 * 其他 chunk 一律原样透传（text 块、tool-call 块、usage、finish 都不动）。
 *
 * 改不动就 fail-open：block.text 可能是只读 getter（宿主用 class 实例），那时保留原样并
 * 让 truncated 为 false —— 少截断一次好过抛异常毁掉整条流。
 */
function truncateReasoning(buffered, reasoningIndexes, droppedChars) {
  const summary = "[已省略 " + droppedChars + " 字符英文思考]";
  const out = [];
  let rewritten = 0;
  for (const chunk of buffered) {
    if (chunk?.type === "reasoning-delta") continue;
    if (chunk?.type === "block-end" && reasoningIndexes.has(chunk.index)) {
      try {
        const block = chunk.block;
        if (block && typeof block === "object") {
          const d = Object.getOwnPropertyDescriptor(block, "text");
          if (!d || d.writable !== false) {
            block.text = summary;
            rewritten += 1;
          }
        }
      } catch {
        /* 只读就保持原样 */
      }
      out.push(chunk);
      continue;
    }
    out.push(chunk);
  }
  return { chunks: out, rewritten, truncated: rewritten > 0 };
}

/**
 * v0.12.0（M1）：带截断的 drain。
 *
 * 为什么不能只处理 buffered：probe() 判出 latin 就提前 return，此时流里还有一半没消费
 * （block-end 还没到）。如果只把 buffered 里的 delta 丢掉、然后普通 drain，剩下的
 * reasoning-delta 会原样吐出去 —— 实测 outChunks=1 但下游仍收到 8 个 delta。
 * 所以截断必须做在 drain 里：凡是 reasoning-delta 一律不吐；遇到 reasoning 的 block-end
 * 就把正文换成摘要再吐。
 */
async function* drainTruncating(iter, reasoningIndexes, summary) {
  try {
    for (;;) {
      const step = await iter.next();
      if (step.done) return;
      const chunk = step.value;
      if (chunk?.type === "reasoning-delta") continue;
      if (chunk?.type === "block-end" && reasoningIndexes.has(chunk.index)) {
        try {
          const block = chunk.block;
          if (block && typeof block === "object") {
            const d = Object.getOwnPropertyDescriptor(block, "text");
            if (!d || d.writable !== false) block.text = summary;
          }
        } catch {
          /* 只读就保持原样 */
        }
      }
      yield chunk;
    }
  } finally {
    await closeQuietly(iter);
  }
}

/**
 * v0.13.0（D4）：旁路监视后续 reasoning 块 —— 原样透传，只记账。
 *
 * 为什么需要它：probe() 判出中文就放行，此后的 reasoning 块不再被检查，
 * 「首段中文、第二段英文」会静默漏放（COMPARE.md §1.4 D4）。真正拦它要扣留到流结束，
 * 那是拿延迟换覆盖；先用这条通道把漏放量测出来，再决定值不值。
 *
 * 只读：不修改任何 chunk，不改变时序，唯一副作用是多写一条 late-latin 事件。
 */
async function* drainWatching(iter, cfg, record, view) {
  let blockText = "";
  let inReasoning = false;
  let watched = 0;
  let lateLatin = 0;
  try {
    for (;;) {
      const step = await iter.next();
      if (step.done) break;
      const chunk = step.value;
      if (chunk?.type === "block-start" && chunk.blockType === "reasoning") {
        inReasoning = true;
        blockText = "";
      } else if (inReasoning && chunk?.type === "reasoning-delta" && typeof chunk.text === "string") {
        if (blockText.length < cfg.scanKeep) blockText = (blockText + chunk.text).slice(0, cfg.scanKeep);
      } else if (inReasoning && chunk?.type === "block-end") {
        inReasoning = false;
        watched += 1;
        if (blockText) {
          const fs1 = fullStats(blockText, cfg);
          if (fs1.verdict === "latin") {
            lateLatin += 1;
            try {
              record({
                kind: "late-latin",
                ...view,
                blockChars: blockText.length,
                watchedBlocks: watched,
                whyCode: whyCode(fs1),
                ...(cfg.keepDroppedSample === true ? { droppedSample: blockText.slice(0, 4096) } : {}),
              });
            } catch {
              /* 记账失败不影响主流程 */
            }
          }
        }
      }
      yield chunk;
    }
  } finally {
    await closeQuietly(iter);
  }
}

async function* drain(iter) {
  try {
    for (;;) {
      const step = await iter.next();
      if (step.done) return;
      yield step.value;
    }
  } finally {
    await closeQuietly(iter);
  }
}

function classifyForLog(text, cfg) {
  try {
    const info = analyze(text ?? "");
    return { han: info.han, words: info.words, latin: info.latinLetters };
  } catch {
    return null;
  }
}

/**
 * v0.10.0：事件里的原因码。full / full-tail 阶段用 fullStats 的码，
 * head 阶段用 headCode 的码 —— 两条路径都有自己的诊断，不再出现「最常发生的
 * head 判死一个字段都没有」。
 */
function eventCode(probeResult, cfg) {
  return probeResult?.fullWhy ? whyCode(probeResult.fullWhy) : headCode(probeResult?.text ?? "", cfg);
}

/**
 * 流在判定之前就结束（或根本没有 reasoning）时的结论：
 * 只有明确"像英文"才判 latin，其余一律放行，绝不用半截样本误杀一次回复。
 */
function verdictish(text, cfg) {
  if (!text) return "done";
  if (classify(text, cfg) === "latin") return "latin";
  // v0.9.0 修法 D（同上）：流在 reasoning 块结束前就收尾时，同样交给 fullStats 复核，
  // 不让「攒不够探测窗」变成漏网通道。
  return fullStats(text, cfg).verdict === "latin" ? "latin" : "done";
}

function bind(ctx, cfg, record, refresh, runtime) {
  const llm = ctx.llm;
  if (!llm || typeof llm.stream !== "function") {
    logger(ctx)?.warn?.("zh-thinking: llm 服务不可用，跳过强制闸门");
    return false;
  }

  // 熔断状态只放内存：重启宿主等于重新给模型一次机会，不需要落盘。
  // v0.5.0：把状态对象挂到 runtime 上，供 /stats 与斜杠命令读取实时冷却剩余时间。
  const state = runtime ?? { streak: 0, cooldownUntil: 0 };
  // v0.13.0：A/B 的调用序号（只在内存里，重启归零 —— 统计按 arm 分组，不需要跨重启连续）。
  let abSeq = 0;
  state.streak = 0;
  state.cooldownUntil = 0;

  ctx.on("llm/stream", (options, next) => {
    refresh?.();
    if (!cfg.gate) return next();
    if (als.getStore()?.skip) return next();
    if (options?.[SKIP]) return next();
    if (options?.reasoningEffort === "off" || options?.reasoningEffort === false) return next();
    if (cfg.skipPurposes.length > 0) {
      const purpose = typeof options?.purpose === "string" ? options.purpose : "";
      if (purpose && cfg.skipPurposes.includes(purpose)) return next();
    }

    // v0.13.0 真 A/B：A 臂 = abProbeChars[0]，B 臂 = abProbeChars[1]，按调用序号奇偶交替。
    // 只在本次调用内临时改 probeChars，不写回 cfg（不污染其它调用与持久配置）。
    let effCfg = cfg;
    let arm = "";
    if (Array.isArray(cfg.abProbeChars) && cfg.abProbeChars.length >= 2) {
      const i = abSeq % 2;
      abSeq += 1;
      arm = i === 0 ? "a" : "b";
      const n = Number(cfg.abProbeChars[i]);
      if (Number.isFinite(n) && n >= 16) effCfg = { ...cfg, probeChars: Math.trunc(n) };
    }

    const view = {
      startedAt: Date.now(),
      purpose: typeof options?.purpose === "string" ? options.purpose : "",
      provider: String(options?.provider ?? ""),
      model: String(options?.model ?? ""),
      attempts: 0,
      discarded: 0,
      verdicts: [],
      firstSample: "",
      // v0.13.0：A/B 的臂标记（空串 = 没开 A/B）。统计按它分组，不按版本号 ——
      // 因为 A/B 是同一版本内两套参数交替，只有 arm 能把它们分开。
      ...(arm ? { arm, armProbeChars: effCfg.probeChars } : {}),
    };

    // 与 billion-context 的做法一致：next() 在监听器里**同步**调用，
    // 保证 waterfall 时序和宿主一致；何时消费由下面的生成器决定。
    const first = openFirst(next);

    return (async function* enforce() {
      try {
        // 熔断：连续 gave-up 到阈值后进冷却，冷却期内一律放行。
        // 目的很实际——顽固执意用英文的模型，重采样只会让 token 翻倍而不会变中文。
        if (Date.now() < state.cooldownUntil) {
          view.attempts = 1;
          record({ kind: "cooldown", ...view, until: state.cooldownUntil });
          // v0.13.0：冷却期本来一律放行（不拦），但 **truncateDropped 仍然要生效** ——
          // 否则冷却期内被判英文的思考还是原样落盘、下一轮继续被当范例（D1 的最后一个洞）。
          // 所以这里也跑一次 probe：只用来决定「要不要截断落盘」，不丢弃、不重采样。
          const cdIter = await asIterator(first);
          if (cfg.truncateDropped) {
            const cdIndexes = new Set();
            const cdProbe = await probe(cdIter, effCfg, cdIndexes);
            if (cdProbe.verdict === "latin") {
              const t = truncateReasoning(cdProbe.buffered, cdIndexes, cdProbe.dropped);
              record({
                kind: "truncated",
                ...view,
                stage: "cooldown",
                truncated: true,
                bufferedRewritten: t.rewritten,
                whyCode: eventCode(cdProbe, cfg),
                discarded: cdProbe.dropped,
              });
              for (const chunk of t.chunks) yield chunk;
              yield* drainTruncating(cdIter, cdIndexes, "[已省略 " + cdProbe.dropped + " 字符英文思考]");
              return;
            }
            for (const chunk of cdProbe.buffered) yield chunk;
            yield* drain(cdIter);
            return;
          }
          for await (const chunk of cdIter) yield chunk;
          return;
        }
        let lastSample = ""; // v0.7.3：上一次被判英文思考的开头样本，重采样时点名反馈
    let lastStage = "head"; // v0.8.0：head=开头判死 / full=全文终审判死，重采样指令据此分级
        for (let attempt = 1; attempt <= cfg.maxAttempts; attempt += 1) {
          view.attempts = attempt;
          const stream = attempt === 1 ? first : openRetry(llm, options, cfg, attempt, lastSample, lastStage);
          const iter = await asIterator(stream);
          const reasoningIndexes = new Set();
          const probeResult = await probe(iter, effCfg, reasoningIndexes);
          const isLast = attempt >= cfg.maxAttempts;
          const verdict = probeResult.verdict;
          if (!view.firstSample && probeResult.text) view.firstSample = probeResult.text.slice(0, 160);

          // v0.10.0 观察模式：判定结论与正式路径完全一致，但什么都不丢。
          // 放在 retry 分支之前，保证 dryRun 期间一次重采样都不会发生。
          if (verdict === "latin" && cfg.dryRun) {
            view.verdicts.push({ attempt, verdict, ...classifyForLog(probeResult.text, cfg) });
            record({
              kind: "dry-run",
              ...view,
              stage: probeResult.stage,
              ...(probeResult.fullWhy ? { fullWhy: probeResult.fullWhy } : {}),
              whyCode: eventCode(probeResult, cfg),
              ...fullSampleOf(cfg, probeResult.text),
              wouldDiscard: probeResult.dropped,
              discarded: 0,
            });
            for (const chunk of probeResult.buffered) yield chunk;
            yield* drain(iter);
            return;
          }

          if (verdict === "latin" && !isLast && !options?.signal?.aborted) {
            view.verdicts.push({ attempt, verdict, ...classifyForLog(probeResult.text, cfg) });
            view.discarded += probeResult.dropped;
            // v0.7.1：事件里记本次增量（旧版记累计快照，stats 会重复计数）
            record({
              kind: "retry",
              ...view,
              stage: probeResult.stage, // v0.8.0：head=开头判死 / full=全文终审判死
            ...(probeResult.fullWhy ? { fullWhy: probeResult.fullWhy } : {}), // v0.8.1：终审依据（可证伪）
            whyCode: eventCode(probeResult, cfg), // v0.10.0：head/full 两阶段统一机器码
              ...fullSampleOf(cfg, probeResult.text), // v0.7.4：keepDroppedSample 时存全文
              discarded: probeResult.dropped,
            });
            lastSample = probeResult.text; // v0.7.3：样本进 retryHint
            lastStage = probeResult.stage || "head";
            await closeQuietly(iter);
            continue;
          }

          view.verdicts.push({ attempt, verdict, ...classifyForLog(probeResult.text, cfg) });
          if (verdict === "latin") {
            view.discarded += probeResult.dropped; // v0.7.0：gave-up 的丢弃量此前漏计
            // v0.10.0 修（来自二轮精读 sweep-a 报告 lib/index.js:493-513）：用户/宿主已取消时
            // 不算「模型顽固」—— 不累加熔断、不改冷却，事件单独记 aborted。
            // retry 分支从 v0.1.0 起就检查 options.signal.aborted（见本文件上面的 :482），
            // gave-up 分支一直没有：用户点取消也会被记成一次 gave-up 并推进 streak，
            // 把「用户放弃」算成「模型顽固」，冷却可能因此被无关的取消提前触发。
            const cancelled = options?.signal?.aborted === true;
            if (!cancelled) {
              state.streak += 1;
              if (state.streak >= cfg.breaker) {
                state.streak = 0;
                state.cooldownUntil = Date.now() + cfg.cooldownMs;
              }
            }
            record({
              kind: cancelled ? "aborted" : "gave-up",
              ...view,
              stage: probeResult.stage, // v0.8.0
              // v0.10.0 修 D2：原来 gave-up 分支漏记 fullWhy（只有 retry 分支记），
              // 导致 0.8.0~0.8.3 期 261 次全文判定 0 条诊断，12-03 的 94 次误杀事后查不出来。
              ...(probeResult.fullWhy ? { fullWhy: probeResult.fullWhy } : {}),
              whyCode: eventCode(probeResult, cfg),
              ...fullSampleOf(cfg, probeResult.text), // v0.7.4
              discarded: probeResult.dropped,
              streak: state.streak,
              cooldownUntil: state.cooldownUntil,
            });
          } else if (!probeResult.sawReasoning) {
            record({ kind: "no-reasoning", ...view, discarded: 0 });
          } else if (verdict === "cjk") {
            state.streak = 0;
            record({ kind: attempt === 1 ? "ok" : "ok-after-retry", ...view, discarded: 0 });
          } else if (probeResult.sawReasoning && probeResult.text === "") {
            // v0.5.0：模型返回了空思考块（block-start(reasoning) 后无任何 delta）。
            // 实测 workbuddy/cn:deepseek-v4.1-flash 大量出现，不是英文漏网，单独分类。
            state.streak = 0;
            record({ kind: "empty-reasoning", ...view });
          } else {
            state.streak = 0;
            record({ kind: "inconclusive", ...view });
          }
          // v0.12.0（M1）：判死且要落盘时，可选择把英文思考改写成摘要 ——
          // 否则它进了会话历史，下一轮模型会把「英文思考被接受」当成范例（D1，13.9 天 2,139,123 字符）。
          if (verdict === "latin" && cfg.truncateDropped) {
            const t = truncateReasoning(probeResult.buffered, reasoningIndexes, probeResult.dropped);
            record({
              kind: "truncated",
              ...view,
              // truncated 表示「这次落盘被截断了」（走的就是这条路径）；
              // bufferedRewritten 是 buffered 里被改写的 block-end 数 ——
              // 判死时通常流还没到 block-end，所以它经常是 0，真正生效的是 drainTruncating。
              truncated: true,
              bufferedRewritten: t.rewritten,
              inChunks: probeResult.buffered.length,
              outChunks: t.chunks.length,
              discarded: probeResult.dropped,
            });;
            for (const chunk of t.chunks) yield chunk;
            yield* drainTruncating(iter, reasoningIndexes, "[已省略 " + probeResult.dropped + " 字符英文思考]");
            return;
          }
          for (const chunk of probeResult.buffered) yield chunk;
          // v0.13.0（D4）：放行之后继续旁路监视后续 reasoning 块，判成英文就记 late-latin。
          yield* effCfg.watchLateBlocks ? drainWatching(iter, effCfg, record, view) : drain(iter);
          return;
        }
        // maxAttempts 用尽：理论上到不了这里（最后一次一定走上面分支）。
        record({ kind: "exhausted", ...view });
      } catch (error) {
        record({ kind: "error", message: String(error?.message ?? error), ...view });
        throw error;
      }
    })();
  });

  return true;
}

function apply(ctx, config) {
  if (applied.has(ctx)) return;
  applied.add(ctx);

  let cfg;
  let record;
  try {
    cfg = loadConfig(ctx, config);
    record = makeSink(cfg);
    // 只记"有没有"这些环境变量（不记值）：诊断状态目录为什么落在包目录用得上。
    record({
      kind: "apply",
      version: describeVersion(),
      cfg,
      env: {
        DSH_HOME: Boolean(process.env.DSH_HOME),
        DSH_PROFILE: Boolean(process.env.DSH_PROFILE),
        DSH_PROFILE_DIR: Boolean(process.env.DSH_PROFILE_DIR),
        DSH_ZH_THINKING_STATE: Boolean(process.env.DSH_ZH_THINKING_STATE),
      },
      pkgRoot: PKG_ROOT,
      cwd: process.cwd(),
    });
  } catch (error) {
    // 配置阶段的异常绝不能把宿主的插件加载带崩。
    logger(ctx)?.warn?.(`zh-thinking: 初始化失败，本次不生效: ${error?.message ?? error}`);
    return;
  }

  if (!cfg.enabled) {
    logger(ctx)?.info?.("zh-thinking: disabled by config");
    return;
  }

  const refresh = makeRefresher(ctx, cfg, config);
  // v0.5.0：熔断状态与配置写入句柄，供 /stats 实时冷却显示与斜杠命令使用。
  const runtime = { streak: 0, cooldownUntil: 0 };
  const writeConfig = (patch) => {
    const file = path.join(cfg.stateDir, "config.json");
    let current = {};
    try {
      current = JSON.parse(fs.readFileSync(file, "utf8")) || {};
    } catch {
      current = {};
    }
    const next = { ...current, ...patch };
    fs.mkdirSync(cfg.stateDir, { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    Object.assign(cfg, next);
    return next;
  };

  try {
    if (cfg.prompt) {
      ctx.inject(["systemPrompt"], (sctx) => {
        try {
          // disposer 必须挂到 effect 上：丢弃它 → 热重载后同名已被占 → "already registered"
          // 被 catch 吞成一条 warn，中文思考规则段永久消失（PATTERNS.md D1 / A-335）。
          const bind =
            typeof sctx.effect === "function"
              ? (fn, label) => sctx.effect(fn, label)
              : typeof ctx.effect === "function"
                ? (fn, label) => ctx.effect(fn, label)
                : (fn) => fn();
          // v0.10.0：order 改为运行时探测（宿主上界 + 1000），不再硬编码 10250。
          const sectionOrder = resolveSectionOrder(sctx, ctx);
          bind(
            () =>
              sctx.systemPrompt.section({
                name: "zh-thinking:language",
                order: sectionOrder,
                text: PROMPT_SECTION,
              }),
            "zh-thinking: language section",
          );
        } catch (error) {
          logger(ctx)?.warn?.(`zh-thinking: 注入系统提示词小节失败: ${error?.message ?? error}`);
        }
      });
    }

    // 即使当前 gate=false 也要挂上监听器：面板随时可以把它打开，不该要求重启宿主。
    ctx.inject(["llm"], (sctx) => {
      try {
        bind(sctx, cfg, record, refresh, runtime);
        logger(ctx)?.info?.(
          `zh-thinking: 已启用 llm/stream 强制闸门（probeChars=${cfg.probeChars}, minHan=${cfg.minHan}, maxAttempts=${cfg.maxAttempts}, gate=${cfg.gate}）`,
        );
      } catch (error) {
        record({ kind: "bind-error", message: String(error?.message ?? error) });
        logger(ctx)?.warn?.(`zh-thinking: 挂载失败: ${error?.message ?? error}`);
      }
    });
    // 给客户端面板与 DOM 探针用的本机 API（/zh-thinking/api/*）。
    ctx.inject(["webServer"], (wctx) => {
      try {
        ctx.effect(
          () =>
            mountApi(wctx.webServer, {
              stateDir: cfg.stateDir,
              version: describeVersion(),
              // 面板要靠它显示"现在真正生效的配置"，而不是 state/config.json 里的残片。
              getConfig: () => loadConfig(ctx, config),
              // v0.5.0：实时熔断状态 + 关闭闸门用的配置写入句柄。
              getRuntime: () => ({
                streak: runtime.streak,
                cooldownUntil: runtime.cooldownUntil,
                cooldownRemainingMs: Math.max(0, runtime.cooldownUntil - Date.now()),
              }),
              writeConfig,
              log: (msg) => logger(ctx)?.warn?.(`zh-thinking: ${msg}`),
            }),
          "zh-thinking: /zh-thinking/api routes",
        );
      } catch (error) {
        logger(ctx)?.warn?.(`zh-thinking: API 挂载失败: ${error?.message ?? error}`);
      }
    });
    // v0.5.0：斜杠命令 /zh-thinking [status|on|off]，不改配置文件也能临时看状态/开关闸门。
    if (cfg.command !== false) {
      ctx.inject(["commands"], (cctx) => {
        try {
          const dispose = cctx.commands.register({
            name: "zh-thinking",
            description: "查看/开关中文思考强制闸门：/zh-thinking [status|on|off]",
            input: { hint: "status | on | off" },
            handler: (invocation) => {
              const arg = String(invocation?.rawInput ?? "").trim().toLowerCase();
              if (arg === "on" || arg === "off") {
                const enabled = arg === "on";
                try {
                  writeConfig({ gate: enabled });
                  cfg.gate = enabled;
                  return { kind: "success", text: `中文思考闸门已${enabled ? "开启" : "关闭"}（下一次调用生效）` };
                } catch (error) {
                  return { kind: "error", text: `写入配置失败: ${error?.message ?? error}` };
                }
              }
              const remaining = Math.max(0, runtime.cooldownUntil - Date.now());
              return {
                kind: "success",
                text: [
                  `中文思考闸门：${cfg.gate ? "开" : "关"}`,
                  `提示词注入：${cfg.prompt ? "开" : "关"}`,
                  `连续判死：${runtime.streak}/${cfg.breaker}`,
                  `冷却剩余：${remaining > 0 ? `${Math.ceil(remaining / 1000)} 秒` : "无"}`,
                  `状态目录：${cfg.stateDir}`,
                ].join("\n"),
              };
            },
          });
          if (typeof dispose === "function") ctx.effect(() => dispose, "zh-thinking: command cleanup");
        } catch (error) {
          logger(ctx)?.warn?.(`zh-thinking: 命令注册失败: ${error?.message ?? error}`);
        }
      });
    }
  } catch (error) {
    logger(ctx)?.warn?.(`zh-thinking: 挂载异常: ${error?.message ?? error}`);
  }
}

function describeVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export { apply, loadConfig };
