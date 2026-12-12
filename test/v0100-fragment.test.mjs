import test from "node:test";
import assert from "node:assert/strict";

import { apply } from "../lib/index.js";

// v0.10.0 P0：分片不变性测试（COMPARE.md 的 N-5，外部先例 @laurent928 的 stream-corpus 范式）。
//
// 一句话问题：判据应该是「这段文本的函数」，不该是「这段文本 + 上游 chunk 切法的函数」。
// 实测证据（A-382）：同一份 747 块语料，step=1 误杀 3 条 / step=8 误杀 5 条 / step=16 误杀 6 条。
//
// 本文件把这条隐患钉成可复现的红灯：对同一段文本按 5 种分片喂给真实 probe()（经由 apply() 挂的
// 真 listener），断言 verdict 与 stage 完全一致。任何一条不齐，说明判据仍在依赖 chunk 边界。
//
// 注意：本测试**故意**可能红灯。红灯不是回归，是待修的已知缺陷 —— 修法见 STATUS.md §3.2 的 P0 第二项。

function splitInto(text, size) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

// 把一段 reasoning 文本按给定分片尺寸构造成 chunk 流。
function blocksFrom(text, size, withText = true) {
  const chunks = [
    { type: "block-start", index: 0, blockType: "reasoning" },
    ...splitInto(text, size).map((t) => ({ type: "reasoning-delta", index: 0, text: t })),
    { type: "block-end", index: 0, block: { type: "reasoning", text } },
  ];
  if (withText) {
    chunks.push(
      { type: "block-start", index: 1, blockType: "text" },
      { type: "text-delta", index: 1, text: "OK" },
      { type: "block-end", index: 1, block: { type: "text", text: "OK" } },
    );
  }
  chunks.push({ type: "usage", usage: { inputTokens: 1, outputTokens: 1 } }, { type: "finish", reason: "stop" });
  return chunks;
}

function makeCtx() {
  const listeners = new Map();
  const services = {};
  const base = {
    logger: { info() {}, warn() {}, debug() {} },
    on(event, fn) {
      listeners.set(event, fn);
      return () => listeners.delete(event);
    },
    inject(deps, callback) {
      const sub = { ...base };
      for (const dep of deps) if (services[dep]) sub[dep] = services[dep];
      callback(sub);
    },
    effect(fn) {
      const dispose = fn();
      return typeof dispose === "function" ? dispose : () => {};
    },
    listeners,
    services,
  };
  return base;
}

// 跑一次判定：返回 {verdict, stage, kinds}。
// 关掉状态落盘（log:false）以便高频调用；dryRun=true 让「判死」不产生重采样，
// 这样每种分片都只跑一次上游（不会因为重采样次数不同而互相干扰）。
async function judgeOnce(text, size, opts = {}) {
  const ctx = makeCtx();
  const events = [];
  const attempts = [blocksFrom(text, size)];
  const llm = {
    stream(options) {
      const script = attempts[0];
      const stream = async function* () {
        for (const c of script) yield c;
      };
      const listener = ctx.listeners.get("llm/stream");
      return listener ? listener(options, stream) : stream();
    },
  };
  ctx.services.llm = llm;
  ctx.services.systemPrompt = {
    sections: [],
    section(entry) {
      this.sections.push(entry);
      return () => {};
    },
  };
  apply(ctx, { log: false, dryRun: true, ...opts });
  const listener = ctx.listeners.get("llm/stream");
  assert.ok(listener, "llm/stream 监听器必须挂上");
  const options = Object.freeze({ provider: "p", model: "m", reasoningEffort: "max", system: "BASE", purpose: "agent-loop" });
  const out = [];
  const first = async function* () {
    for (const c of attempts[0]) yield c;
  };
  for await (const chunk of listener(options, first)) out.push(chunk);
  return { out, ctx };
}

// 直接读 lib/index.js 内部 probe 的可见结果不方便，所以改用「行为等价」判据：
// dryRun 下判死会写 kind:"dry-run" 事件。我们把 log 打开、把状态目录指到临时目录，
// 用事件类型反推 verdict（dry-run ⇒ 判 latin；无事件 ⇒ 放行 cjk/pending/release）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function tempState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-frag-"));
}

function readEvents(dir) {
  const file = path.join(dir, "events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

async function verdictOf(text, size) {
  const stateDir = tempState();
  const ctx = makeCtx();
  const calls = [];
  const script = blocksFrom(text, size);
  const llm = {
    stream(options) {
      calls.push(options);
      const s = async function* () {
        for (const c of script) yield c;
      };
      const listener = ctx.listeners.get("llm/stream");
      return listener ? listener(options, s) : s();
    },
  };
  ctx.services.llm = llm;
  ctx.services.systemPrompt = {
    sections: [],
    section(e) { this.sections.push(e); return () => {}; },
  };
  apply(ctx, { stateDir, dryRun: true });
  const listener = ctx.listeners.get("llm/stream");
  const options = Object.freeze({ provider: "p", model: "m", reasoningEffort: "max", system: "BASE", purpose: "agent-loop" });
  const first = async function* () {
    for (const c of script) yield c;
  };
  let count = 0;
  for await (const _ of listener(options, first)) count += 1;
  const evs = readEvents(stateDir);
  const dry = evs.find((e) => e.kind === "dry-run");
  const ok = evs.find((e) => e.kind === "ok");
  const inconc = evs.find((e) => e.kind === "inconclusive");
  const verdict = dry ? "latin" : ok ? "cjk" : inconc ? "inconclusive" : "unknown";
  return { verdict, stage: dry ? dry.stage : null, chunks: count, whyCode: dry ? dry.whyCode : null, evs };
}

const FRAGMENT_SIZES = [7, 11, 64, 256, 1024];

const SAMPLES = {
  // 纯中文技术思考（含路径/标识符），来自真实日志的形状
  zhTech:
    "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。" +
    "先看 lib/index.js 的 probe 分支，确认 probeChars 与 cjkRatio 的默认值，" +
    "再核对 test/gate.test.mjs 里那条断言是不是钉死了旧值。",
  // 中文开头 + 英文正文（全文终审的目标形态）
  zhHeadEnBody:
    "先看一眼这个报错：" +
    "Let me check the host contract before re-dispatching anything at all. ".repeat(6),
  // 纯英文
  en: "Let me check whether the host allows re-dispatching inside the waterfall, then weigh the retry cost.",
  // 极短中文（应 pending / 放行）
  zhShort: "我先看",
  // ── 以下两块来自真实会话 sess-4d52.jsonl，是 verify/diag 实测出的「分片敏感区」样本。
  // 它们不是构造出来的边缘值，而是真实中文技术思考：han 数低（46 / 26）、cjkRatio 在边缘，
  // 同一文本在不同分片下会分别落到 cjk 与 latin（见 work/tmp/frag-real.mjs 的实测输出）。
  // 自造样本（上面四个）在 5 种分片下全部一致 —— 那正说明「自造样本测不出这个问题」。
  realT9S189:
    "远端 main = ee37e4f ✓ 与本地 HEAD 一致。\n\nzip 213060 字节（包含 docs/console.png 161KB？那 161741 + 源码 ≈ 213KB ✓）。\n\n" +
    "现在建 release v2.0.0 + 上传资产。\n\n写脚本 work/tmp/webhost-release.mjs：\n- 读 token\n" +
    "- POST /repos/xiaobu573040026/dsh-web-host/releases {tag_name:\"v2.0.0\", body: ...}\n- 422 → PATCH\n" +
    "- DELETE 同名资产\n- POST uploads.github.com\n\n注意还没打 tag。需要 git tag -a v2.0.0 + push tag。\n\n先 tag + push tag，再 release。\n\n一起做。",
  realT10S205:
    "work/dsh-zh-thinking/package.json 存在（1855B）。work/dsh-sunder/package.json 存在。\n\n" +
    "现在读 zh-thinking 的 section 注册段（大约在 lib/index.js:500-540）。\n\n" +
    "用 ultra_files 读 work/dsh-zh-thinking/lib/index.js offset 495 limit 50。\n\n" +
    "同时读 package.json 看 scripts/test。\n\n并行两个调用。",
};

// 自造样本：验证常规形态稳定（这几条应当是绿的）。
const SYNTHETIC = ["zhTech", "zhHeadEnBody", "en", "zhShort"];
// 真实敏感块：已知缺陷，标 todo。修法见 STATUS.md §3.2 P0 第二项。
// todo 的意义：它会在报告里显式出现「已知有问题」，而不是被 assert.ok(true) 盖成假绿。
const KNOWN_FRAGILE = ["realT9S189", "realT10S205"];

async function diffOf(text) {
  const results = [];
  for (const size of FRAGMENT_SIZES) results.push({ size, ...(await verdictOf(text, size)) });
  const verdicts = [...new Set(results.map((r) => r.verdict))];
  const detail = results.map((r) => r.size + "=>" + r.verdict + (r.stage ? "/" + r.stage : "")).join(", ");
  return { stable: verdicts.length === 1, detail };
}

for (const name of SYNTHETIC) {
  test("分片不变性 · " + name + " · 5 种分片必须得到同一 verdict", async () => {
    const d = await diffOf(SAMPLES[name]);
    assert.ok(d.stable, "常规样本出现了分片依赖（这会是新缺陷）：" + d.detail);
  });
}

for (const name of KNOWN_FRAGILE) {
  test(
    "分片不变性 · " + name + " · 已知缺陷：真实敏感块会分片依赖",
    { todo: "A-382：cjkRatio 非单调 + 首次取样点由 chunk 粒度决定；修法待做" },
    async () => {
      const d = await diffOf(SAMPLES[name]);
      assert.ok(d.stable, "分片改变了判定：" + d.detail);
    },
  );
}

test("分片不变性 · 每种分片都必须把全部 chunk 交给下游（不许吞流）", async () => {
  const text = SAMPLES.zhTech;
  for (const size of FRAGMENT_SIZES) {
    const r = await verdictOf(text, size);
    const expected = blocksFrom(text, size).length;
    assert.equal(r.chunks, expected, "分片 " + size + " 时下游收到的 chunk 数不对（应逐 chunk 相同）");
  }
});
