/**
 * v0.7.4 专项测试：韩语谚文判定 / keepDroppedSample 隐私开关 / recent 全文透传。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { classify, analyze, explain } from "../lib/judge.js";
import { summarize } from "../lib/stats.js";
import { apply } from "../lib/index.js";

// ---------------------------------------------------------------- judge：谚文判定

const KR = "이 문제를 분석해 보겠습니다. 그 다음 계산 결과를 정리하겠습니다.";

test("judge: 韩文思考（谚文主导）判 latin，与英文/日文同路", () => {
  assert.equal(classify(KR), "latin");
});

test("judge: 中文思考偶尔引用谚文（hangul <= han）不误伤", () => {
  const zh = "我需要先查「한국」这个词的汉字词源，然后再翻译这段说明书里的术语。";
  assert.equal(classify(zh), "cjk");
});

test("judge: analyze 返回 hangul 计数", () => {
  assert.equal(analyze("한국어 분석").hangul, 5);
  assert.equal(analyze("我需要先分析这个问题的边界条件").hangul, 0);
});

test("judge: explain 对韩文给出谚文理由", () => {
  const e = explain(KR);
  assert.equal(e.verdict, "latin");
  assert.ok(e.reasons.some((r) => r.includes("谚文") && r.includes("韩文")), "理由要点名谚文与韩文: " + e.reasons.join(" | "));
});

test("judge: 判定优先级 —— 谚文主导优先于汉字（韩文汉字词混排仍判 latin）", () => {
  // 韩文思考里夹汉字词（漢字語）：谚文 6 > 汉字 4 ⇒ latin
  const mixed = "이 문제는 漢字語 표현이 많네요. 계산을 진행하겠습니다. 먼저 정리부터 합니다.";
  assert.equal(classify(mixed), "latin");
});

// ---------------------------------------------------------------- stats：recent 透传 droppedSample

test("stats: recent 条目透传 droppedSample（keepDroppedSample 的事件）", () => {
  const events = [
    { kind: "retry", provider: "p1", model: "m1", at: 1700000000000, discarded: 120, firstSample: "Let me check", droppedSample: "Let me check whether the host allows re-dispatching." },
    { kind: "ok-after-retry", provider: "p1", model: "m1", at: 1700000001000, discarded: 0 },
  ];
  const s = summarize(events);
  const retry = s.recent.find((r) => r.kind === "retry");
  assert.ok(retry, "recent 必须含 retry");
  assert.equal(retry.droppedSample, "Let me check whether the host allows re-dispatching.");
  const ok = s.recent.find((r) => r.kind === "ok-after-retry");
  assert.equal(ok.droppedSample, "", "无全文的事件 droppedSample 为空串");
});

// ---------------------------------------------------------------- bind：keepDroppedSample 开关行为
// （gate.test.mjs 的精简样板：假 ctx + 假 llm 跑真实 listener）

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
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-v074-"));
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

test("闸门: keepDroppedSample 默认关闭 —— retry 事件不携带全文", async () => {
  const english = makeChunkFactory()(EN);
  const chinese = makeChunkFactory()(ZH);
  const { calls, stateDir, run } = install([english, chinese]);
  await run();
  assert.equal(calls.length, 1, "应重采样一次");
  const retry = events(stateDir).find((e) => e.kind === "retry");
  assert.ok(retry, "必须有 retry 事件");
  assert.equal(retry.droppedSample, undefined, "默认关闭时不存全文");
  assert.ok(retry.firstSample.length > 0, "firstSample 摘要仍在");
});

test("闸门: keepDroppedSample 开启 —— retry 事件携带全文；超长截断到 4096", async () => {
  const long = "The user wants a very long English reasoning sample. " + "A".repeat(6000);
  const english = makeChunkFactory()(long);
  const chinese = makeChunkFactory()(ZH);
  const { calls, stateDir, run } = install([english, chinese], { keepDroppedSample: true });
  await run();
  assert.equal(calls.length, 1);
  const retry = events(stateDir).find((e) => e.kind === "retry");
  assert.ok(retry, "必须有 retry 事件");
  assert.equal(typeof retry.droppedSample, "string", "开启后必须存全文");
  assert.ok(retry.droppedSample.length <= 4096, "全文截断到 4096 字符: " + retry.droppedSample.length);
  assert.ok(retry.droppedSample.startsWith("The user wants"), "全文以被丢弃样本开头");
});

test("闸门: keepDroppedSample 开启 —— 熔断 gave-up 事件同样携带全文", async () => {
  const en1 = makeChunkFactory()(EN);
  const en2 = makeChunkFactory()(EN);
  const en3 = makeChunkFactory()(EN);
  const zh = makeChunkFactory()(ZH);
  // breaker=2：两次英文即熔断，第二次不重采样（gave-up）
  const { calls, stateDir, run } = install([en1, en2, en3, zh], { keepDroppedSample: true, breaker: 2 });
  await run();
  assert.equal(calls.length, 1, "breaker=2 时第二次英文直接熔断，不再重采样");
  const gaveUp = events(stateDir).find((e) => e.kind === "gave-up");
  assert.ok(gaveUp, "必须有 gave-up 事件");
  assert.equal(typeof gaveUp.droppedSample, "string", "熔断事件也存全文");
  assert.ok(gaveUp.droppedSample.startsWith("Let me check"), "全文以被丢弃样本开头");
});
