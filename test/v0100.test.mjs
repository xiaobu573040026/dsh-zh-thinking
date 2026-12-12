import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fullStats, whyCode, FULL_HAN_GUARD } from "../lib/judge.js";
import { apply, PROMPT_SECTION } from "../lib/index.js";
import { summarize } from "../lib/stats.js";

// v0.10.0 测试：验证三件新事物
//   1. whyCode() 的单码与 fullStats() 的真实判据一一对应（防两处漂移）
//   2. section order 运行时探测（宿主上界跟随 / 抛错回退 / 方法缺失回退）
//   3. dryRun 观察模式（判英文但原样透传、不重采样、不计熔断）
//
// helper 与 test/gate.test.mjs 保持同构 —— 假 ctx + 假 llm 跑真实的 apply()/listener 路径。

const ZH = "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。";
const EN = "Let me check whether the host allows re-dispatching inside the waterfall, then weigh the retry cost.";

function makeChunkFactory() {
  let index = 0;
  return function block(text) {
    const i = index;
    const chunks = [
      { type: "block-start", index: i, blockType: "reasoning" },
      ...split(text).map((t) => ({ type: "reasoning-delta", index: i, text: t })),
      { type: "block-end", index: i, block: { type: "reasoning", text } },
      { type: "block-start", index: i + 1, blockType: "text" },
      { type: "text-delta", index: i + 1, text: "回答。" },
      { type: "block-end", index: i + 1, block: { type: "text", text: "回答。" } },
      { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
      { type: "finish", reason: "stop" },
    ];
    index += 2;
    return chunks;
  };
}

function split(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 7) out.push(text.slice(i, i + 7));
  return out;
}

function scriptOf(chunks) {
  return async function* () {
    for (const chunk of chunks) yield chunk;
  };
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

async function collect(iterable) {
  const out = [];
  for await (const chunk of iterable) out.push(chunk);
  return out;
}

function tempState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-0100-"));
}

function events(dir) {
  const file = path.join(dir, "events.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const options = Object.freeze({
  provider: "workbuddy",
  model: "cn:deepseek-v4.1-flash",
  reasoningEffort: "max",
  messages: Object.freeze([{ role: "user", content: "hi" }]),
  system: "BASE",
  purpose: "agent-loop",
});

function install(attempts, config = {}) {
  const stateDir = config.stateDir ?? tempState();
  const ctx = makeCtx();
  const calls = [];
  const llm = {
    stream(opts) {
      calls.push(opts);
      const script = attempts[Math.min(calls.length, attempts.length - 1)];
      const stream = () => scriptOf(script)();
      const listener = ctx.listeners.get("llm/stream");
      return listener ? listener(opts, stream) : stream();
    },
  };
  ctx.services.llm = llm;
  ctx.services.systemPrompt = {
    sections: [],
    getSectionOrder(name) {
      if (config.hostSectionOrderThrows) throw new Error("boom");
      if (name !== "DEPLOYMENT_PERSONA_SUFFIX") return undefined;
      return config.hostSectionMax;
    },
    section(entry) {
      this.sections.push(entry);
      return () => {};
    },
  };
  apply(ctx, { stateDir, ...config });
  const listener = ctx.listeners.get("llm/stream");
  const run = (opts = options) => {
    const first = () => scriptOf(attempts[0])();
    return collect(listener ? listener(opts, first) : first());
  };
  return { ctx, calls, stateDir, listener, run };
}

// ---------------------------------------------------------------------------
// 1. whyCode：单码必须与 fullStats 的判据同源
// ---------------------------------------------------------------------------

test("v0.10.0 whyCode: 与 fullStats 判定一一对应（交叉断言，防两处漂移）", () => {
  const cases = [];
  // 极短块：fullStats 不做判定
  cases.push("太短");
  // 汉字护栏
  cases.push("中".repeat(FULL_HAN_GUARD + 5));
  // 零汉字长英文（≥64 干净字符、≥24 字母）
  cases.push(EN + " " + EN);
  // 中文正文含少量英文标识符
  cases.push(ZH + " probeChars 与 cjkRatio 都要核对，" + ZH);
  for (const text of cases) {
    const fs1 = fullStats(text, {});
    const code = whyCode(fs1);
    assert.notEqual(code, "unknown", "whyCode 不该对真实 fullStats 结果返回 unknown");
    if (fs1.verdict === "latin") {
      assert.ok(
        code === "zero-han" || code === "english-lines" || code === "english-run",
        "判 latin 时必须落到三个 latin 码之一，实际=" + code + " text=" + text.slice(0, 20),
      );
    } else {
      assert.ok(
        code === "short" || code === "han-guard" || code === "cjk-body",
        "判 release 时必须落到 release 三码之一，实际=" + code,
      );
    }
  }
});

test("v0.10.0 whyCode: 结构不符时返回 unknown 而不是抛错", () => {
  assert.equal(whyCode(null), "unknown");
  assert.equal(whyCode(undefined), "unknown");
  assert.equal(whyCode({}), "unknown");
  assert.equal(whyCode({ cleanLength: "x" }), "unknown");
});

test("v0.10.0 whyCode: 汉字护栏优先于任何英文占比（护栏在第一条）", () => {
  // 400 个汉字 + 一大段英文：fullStats 必须 release，whyCode 必须是 han-guard
  const mixed = "这是中文思考".repeat(80) + " " + EN + " " + EN;
  const fs1 = fullStats(mixed, {});
  assert.equal(fs1.verdict, "release");
  assert.equal(whyCode(fs1), "han-guard");
});

// ---------------------------------------------------------------------------
// 2. order 运行时探测
// ---------------------------------------------------------------------------

test("v0.10.0 order: 方法缺失时回退 11200（不硬编码 10250）", () => {
  const { ctx } = install([makeChunkFactory()(ZH)], { hostSectionMax: undefined });
  assert.equal(ctx.services.systemPrompt.sections.length, 1);
  assert.equal(ctx.services.systemPrompt.sections[0].order, 11200);
});

test("v0.10.0 order: 宿主报告上界 10500 → order 11500（跟随宿主演进）", () => {
  const { ctx } = install([makeChunkFactory()(ZH)], { hostSectionMax: 10500 });
  assert.equal(ctx.services.systemPrompt.sections[0].order, 11500);
});

test("v0.10.0 order: 宿主上界低于兜底时取兜底（不因探测值小而倒退）", () => {
  const { ctx } = install([makeChunkFactory()(ZH)], { hostSectionMax: 9000 });
  assert.equal(ctx.services.systemPrompt.sections[0].order, 11200);
});

test("v0.10.0 order: getSectionOrder 抛错时回退 11200，不把异常抛给插件加载", () => {
  const { ctx } = install([makeChunkFactory()(ZH)], { hostSectionOrderThrows: true });
  assert.equal(ctx.services.systemPrompt.sections.length, 1, "抛错也必须注册上 section");
  assert.equal(ctx.services.systemPrompt.sections[0].order, 11200);
});

test("v0.10.0 提示词: 含可判定首句 few-shot（正向示范，不只黑名单）", () => {
  assert.ok(PROMPT_SECTION.includes("正确的开头长这样"), "必须给正向示范");
  assert.ok(PROMPT_SECTION.includes("先把涉及到的三个文件读一遍"), "示范句必须是可照抄的中文首句");
  assert.ok(PROMPT_SECTION.includes("Let me"), "黑名单保留为辅助");
  // 首字符必须是中文 —— 否则注入的这段本身就在示范英文起句
  // 【 属于 CJK 符号和标点（U+3010），不是统一表意文字 —— 旧断言只认 U+4E00-9FFF 会误报。
  assert.match(PROMPT_SECTION.slice(0, 1), /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/, "段首必须是中文字符，不能是英文字母");
});

// ---------------------------------------------------------------------------
// 3. dryRun 观察模式
// ---------------------------------------------------------------------------

test("v0.10.0 dryRun: 判英文但原样透传，记 dry-run，不重采样", async () => {
  const english = makeChunkFactory()(EN);
  const { calls, stateDir, run } = install([english], { dryRun: true });
  const out = await run();
  assert.deepEqual(out, english, "观察模式下下游必须看到与无插件时逐 chunk 相同的流");
  assert.equal(calls.length, 0, "观察模式下不许重采样");
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("dry-run"), "必须记一条 dry-run 事件");
  assert.ok(!kinds.includes("retry"), "不许出现 retry");
  assert.ok(!kinds.includes("gave-up"), "不许出现 gave-up");
  const ev = events(stateDir).find((e) => e.kind === "dry-run");
  assert.ok(ev.wouldDiscard > 0, "必须记下「本该丢弃多少字符」");
  assert.equal(ev.discarded, 0, "观察模式不产生真实丢弃");
});

test("v0.10.0 dryRun: 连续判英文也不计入熔断（不进 cooldown）", async () => {
  const english = makeChunkFactory()(EN);
  const { stateDir, run } = install([english], { dryRun: true, breaker: 2, cooldownMs: 60_000 });
  for (let i = 0; i < 5; i += 1) await run();
  const kinds = events(stateDir).map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === "dry-run").length, 5);
  assert.ok(!kinds.includes("cooldown"), "观察模式烧不到 token，不该触发成本保护");
  assert.ok(!kinds.includes("gave-up"));
});

test("v0.10.0 dryRun: 中文照常放行（观察模式只影响 latin 分支）", async () => {
  const chinese = makeChunkFactory()(ZH);
  const { stateDir, run } = install([chinese], { dryRun: true });
  const out = await run();
  assert.deepEqual(out, chinese);
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("ok"));
  assert.ok(!kinds.includes("dry-run"));
});

test("v0.10.0 dryRun: 显式 false 时行为与 v0.9.0 完全一致（真丢弃真重采样）", async () => {
  const english = makeChunkFactory()(EN);
  const chinese = makeChunkFactory()(ZH);
  const { calls, stateDir, run } = install([english, chinese], { dryRun: false });
  const out = await run();
  assert.deepEqual(out, chinese, "下游只该看到重采样后的中文那一次");
  assert.equal(calls.length, 1, "必须发生一次重采样");
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("retry"));
  assert.ok(kinds.includes("ok-after-retry"));
  assert.ok(!kinds.includes("dry-run"));
});

// ---------------------------------------------------------------------------
// 4. gave-up 的诊断字段（D2 回归）
// ---------------------------------------------------------------------------

test("v0.10.0 gave-up 必须带 whyCode（D2 回归：旧版 gave-up 一个诊断字段都没有）", async () => {
  const english = makeChunkFactory()(EN);
  const { stateDir, run } = install([english], { maxAttempts: 1 });
  await run();
  const gaveUp = events(stateDir).find((e) => e.kind === "gave-up");
  assert.ok(gaveUp, "maxAttempts=1 且判英文 ⇒ 必须 gave-up");
  assert.ok(typeof gaveUp.whyCode === "string" && gaveUp.whyCode.length > 0, "whyCode 必须是机器可读单码");
  // 本例走 head 阶段（开头就判出英文），所以是 head-* 码；full 阶段才会带 fullWhy。
  assert.match(gaveUp.whyCode, /^head-/, "短英文应在 head 阶段判死");
});

test("v0.10.0 gave-up 在 full 阶段判死时同时带 fullWhy（真正的 D2 回归点）", async () => {
  // 构造一个「中文开头 + 大量英文正文」的长块（≥64 干净字符），让 fullStats 判 latin 而不是 classify。
  // classify 会先判 cjk（汉字够）→ pendingFull → 块尾 fullStats 判英文主导 → full 阶段判死。
  const hybrid = "先看一眼这个报错：" + "Let me check the host contract before re-dispatching anything at all. ".repeat(6);
  const blocks = makeChunkFactory()(hybrid);
  const { stateDir, run } = install([blocks], { maxAttempts: 1 });
  await run();
  const gaveUp = events(stateDir).find((e) => e.kind === "gave-up");
  // 不许用 if(...) 空过：那会让"构造没打中"变成一条永远绿的假测试。
  assert.ok(gaveUp, "混合文本应被判英文（maxAttempts=1 ⇒ gave-up）");
  assert.equal(gaveUp.stage, "full", "必须走到 full 阶段，否则这条测不到 D2 的真实回归点");
  assert.ok(gaveUp.fullWhy, "full 阶段判死必须带 fullWhy —— 这正是 12-03 事故查不出来的原因");
  assert.equal(typeof gaveUp.fullWhy.why, "string");
  assert.ok(typeof gaveUp.whyCode === "string" && gaveUp.whyCode.length > 0);
});

test("v0.10.0 stats: dry-run 单独统计，绝不污染 retry/gave-up/discarded 口径", () => {
  const evts = [
    { kind: "apply", t: "2026-12-12T10:00:00Z", cfg: {} },
    {
      kind: "dry-run", t: "2026-12-12T10:01:00Z", provider: "p", model: "m",
      wouldDiscard: 100, discarded: 0, whyCode: "head-zero-han", firstSample: "Let me check the host",
    },
    {
      kind: "retry", t: "2026-12-12T10:02:00Z", provider: "p", model: "m",
      discarded: 50, whyCode: "english-run", firstSample: "We need to check", stage: "full",
    },
    { kind: "ok-after-retry", t: "2026-12-12T10:03:00Z", provider: "p", model: "m", discarded: 0 },
  ];
  const s = summarize(evts, { now: Date.parse("2026-12-12T11:00:00Z") });
  assert.equal(s.dryRuns, 1, "dry-run 次数必须单独可读");
  assert.equal(s.wouldDiscardChars, 100, "本该丢弃的字符数必须单独可读");
  assert.equal(s.retries, 1, "dry-run 不得计入 retries");
  assert.equal(s.gaveUp, 0, "dry-run 不得计入 gaveUp");
  assert.equal(s.discardedChars, 50, "dry-run 的 wouldDiscard 绝不能混进 discardedChars");
  assert.equal(s.byWhyCode["head-zero-han"], 1);
  assert.equal(s.byWhyCode["english-run"], 1);
  assert.equal(s.fullRetries, 1);
});

test("v0.10.0 stats: 观察模式的命中率可算（dryRunRate = dry / (calls + dry)）", () => {
  const evts = [
    { kind: "ok", t: "2026-12-12T10:00:00Z", provider: "p", model: "m" },
    { kind: "dry-run", t: "2026-12-12T10:01:00Z", provider: "p", model: "m", wouldDiscard: 10, whyCode: "head-latin" },
  ];
  const s = summarize(evts, { now: Date.parse("2026-12-12T11:00:00Z") });
  assert.equal(s.calls, 1);
  assert.equal(s.dryRuns, 1);
  assert.ok(Math.abs(s.dryRunRate - 0.5) < 1e-9, "命中率必须能被面板直接读，实际=" + s.dryRunRate);
});

test("v0.10.0 abort: 用户取消时记 aborted 而不是 gave-up，且不累加熔断", async () => {
  const english = makeChunkFactory()(EN);
  const stateDir = tempState();
  const { calls, run } = install([english], { maxAttempts: 1, breaker: 1, stateDir });
  // breaker=1 ⇒ 只要有一次「非取消的 gave-up」就会立刻进冷却。
  // 这里发一个已 abort 的 signal：事件必须是 aborted，streak 不许推进。
  const ac = new AbortController();
  ac.abort();
  const out = await run({ ...options, signal: ac.signal });
  assert.ok(Array.isArray(out), "取消也要把已缓冲的 chunk 交出去，不许吞流");
  const kinds = events(stateDir).map((e) => e.kind);
  assert.ok(kinds.includes("aborted"), "必须记 aborted，实际 kinds=" + JSON.stringify(kinds));
  assert.ok(!kinds.includes("gave-up"), "取消不是模型顽固，不许记 gave-up");
  assert.ok(!kinds.includes("cooldown"), "取消不该触发冷却（breaker=1 也没触发才说明 streak 没被推进）");
  assert.equal(calls.length, 0);
});

test("v0.10.0 abort: 非取消的 gave-up 仍然照旧累加熔断（防止把 aborted 检查做成一刀切）", async () => {
  const english = makeChunkFactory()(EN);
  const { stateDir, run } = install([english], { maxAttempts: 1, breaker: 1 });
  await run();
  const after1 = events(stateDir).map((e) => e.kind);
  assert.ok(after1.includes("gave-up"));
  assert.ok(!after1.includes("aborted"));
  assert.ok(!after1.includes("cooldown"), "冷却事件在「下一次调用开始时」才写，第一次看不到");
  // 第二次进来时已过冷却判定 ⇒ 必须看到 cooldown。
  await run();
  const after2 = events(stateDir).map((e) => e.kind);
  assert.ok(after2.includes("cooldown"), "breaker=1 的第一次真 gave-up 必须把下一次推进冷却");
});

test("v0.10.0 retry 也必须带 whyCode（便于按原因分组统计）", async () => {
  const english = makeChunkFactory()(EN);
  const chinese = makeChunkFactory()(ZH);
  const { stateDir, run } = install([english, chinese]);
  await run();
  const retry = events(stateDir).find((e) => e.kind === "retry");
  assert.ok(retry);
  assert.ok(typeof retry.whyCode === "string" && retry.whyCode.length > 0, "retry 事件必须带 whyCode 才能按原因分组");
});
