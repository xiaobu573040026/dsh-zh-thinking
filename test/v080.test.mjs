// v0.8.0：全文终审 + 中文密度防线 + retryHint 分级
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { classify, fullVerdict, retryHint, analyze } from "../lib/judge.js";
import { apply } from "../lib/index.js";

// ---------------------------------------------------------------------------
// 单元：classify 密度防线
// ---------------------------------------------------------------------------

test("classify: 套话掩护（少量中文 + 英文正文）不再判 cjk", () => {
  const t = "好的，我来分析一下。Let me analyze the structure of this document carefully and examine all the important details";
  assert.equal(classify(t), "latin");
});

test("classify: cjkRatio=0 恢复旧行为", () => {
  const t = "好的，我来分析一下。Let me analyze the structure of this document carefully and examine all the important details";
  assert.equal(classify(t, { cjkRatio: 0 }), "cjk");
});

test("classify: 正常中文思考与中文夹英文术语不受密度防线影响", () => {
  assert.equal(classify("我需要先分析这个问题的核心结构，然后确定实现路径和边界条件"), "cjk");
  assert.equal(classify("我需要先理解 state machine 这个概念的含义，然后再设计状态表"), "cjk");
});

// ---------------------------------------------------------------------------
// 单元：fullVerdict 全文终审
// ---------------------------------------------------------------------------

test("fullVerdict: 中文开头 + 英文主导正文 → latin", () => {
  const t = "好的，我来分析。" + "Let me first check the database schema and then examine all the API endpoints carefully before deciding on the implementation approach for this task".repeat(2);
  assert.equal(fullVerdict(t), "latin");
});

test("fullVerdict: 全中文长文 → release", () => {
  const t = "我需要先分析这个问题的核心结构，确定输入输出的边界条件，然后设计实现路径。这个问题可以分为三个步骤来解决，每一步都有明确的验证标准，最后再统一复查一遍。";
  assert.equal(fullVerdict(t), "release");
});

test("fullVerdict: 中文为主、夹少量英文标识符 → release（保守不误杀）", () => {
  const t = "我先看看这个 API 的返回格式，然后决定怎么处理 response 里的 data 字段，把 items 列表逐条映射成表格输出。";
  assert.equal(fullVerdict(t), "release");
});

test("fullVerdict: 空文本 → release", () => {
  assert.equal(fullVerdict(""), "release");
});

// ---------------------------------------------------------------------------
// 单元：retryHint 分级
// ---------------------------------------------------------------------------

test("retryHint: stage=full 点名中途转英文并要求全程中文", () => {
  const full = retryHint("好的，我来 let me check", "full");
  assert.match(full, /中途大段转成了英文/);
  assert.match(full, /不允许只开头摆几个中文字/);
  const head = retryHint("Let me check", "head");
  assert.doesNotMatch(head, /中途大段转成了英文/);
});

// ---------------------------------------------------------------------------
// 集成：fullScan 块尾终审 —— 中文开头过闸、全文英文主导 → 拦下重采样
// ---------------------------------------------------------------------------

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
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-v080-"));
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
    section(sec) {
      this.sections.push(sec);
    },
  };
  apply(ctx, { stateDir, ...config });
  const listener = ctx.listeners.get("llm/stream");
  return {
    calls,
    stateDir,
    run: () => collect(listener({ ...options }, () => scriptOf(attempts[0])())),
  };
}

const block = makeChunkFactory();
// 开头 80+ 字符纯中文（过 cjk 判定 + 密度 0.25），后面接大段英文正文
const HEAD_ZH = "我先从头梳理一遍这个需求，把用户提到的每个要点都拆开，逐条对照现有的实现，确认哪些已经覆盖、哪些还有缺口，然后再动手。";
const LONG_EN =
  "Let me first check the database schema and then examine all the API endpoints carefully before deciding on the implementation approach for this task. The response format needs validation and the error paths need proper handling throughout the whole module.";
// v0.8.2 起终审要求「纯英文长行占比 ≥0.7」，单行拼成的样本行数太少会落在已知取舍区（短样本放行）。
// 机制测试关心的是「能拦下并重采样」，所以用真实的多行英文正文形态。
const LONG_EN_MULTILINE = [
  LONG_EN,
  "I should check the transaction middleware to see if it properly handles rollback on failure and whether the catch block only logs the error.",
  "The retry logic also needs a second look because it might swallow errors silently and make the failure invisible in production logs.",
].join("\n");
const ZH_RETRY = "我重新用中文把整个思路写一遍：先分析数据结构，再确定处理顺序，最后检查边界条件与错误路径，确保实现完整可靠。";

test("fullScan: 中文开头英文正文在块尾被终审拦下并重采样（stage=full）", async () => {
  const t = install([block(HEAD_ZH + "\n" + LONG_EN_MULTILINE), block(ZH_RETRY)]);
  const chunks = await t.run();
  // 外层流直接走 listener，不经过 mock llm.stream；calls 数的是重采样次数 = 1
  assert.equal(t.calls.length, 1, "应重采样一次");
  // 重采样 system 带点名指令
  const retrySystem = String(t.calls[0].system ?? "");
  assert.match(retrySystem, /中途大段转成了英文/);
  // 事件：retry(stage=full) + ok-after-retry
  const evs = events(t.stateDir).filter((e) => e.kind !== "apply");
  const kinds = evs.map((e) => e.kind);
  assert.ok(kinds.includes("retry"), "应有 retry 事件: " + JSON.stringify(kinds));
  assert.ok(kinds.includes("ok-after-retry"), "应有 ok-after-retry: " + JSON.stringify(kinds));
  const retryEv = evs.find((e) => e.kind === "retry");
  assert.equal(retryEv.stage, "full");
  // 下游收到的是第二次尝试的完整流（中文 reasoning + text 块 + usage + finish）
  const deltas = chunks.filter((c) => c.type === "reasoning-delta");
  assert.ok(deltas.length > 0);
  assert.match(deltas.map((c) => c.text).join(""), /重新用中文/);
  assert.equal(chunks[chunks.length - 1].type, "finish");
});

test("fullScan: 纯中文思考不受终审影响（ok，无重采样）", async () => {
  const zhLong = "我需要先分析这个问题的核心结构，确定输入输出的边界条件，然后设计实现路径。这个问题可以分为三个步骤来解决，每一步都有明确的验证标准，最后再统一复查一遍所有细节确保完整。";
  const t = install([block(zhLong)]);
  await t.run();
  assert.equal(t.calls.length, 0, "不应重采样");
  const evs = events(t.stateDir).filter((e) => e.kind !== "apply");
  assert.ok(evs.some((e) => e.kind === "ok"), JSON.stringify(evs.map((e) => e.kind)));
  assert.ok(!evs.some((e) => e.kind === "retry"));
});

test("fullScan=false: 恢复 v0.7.x 行为（中文开头英文正文放行）", async () => {
  const t = install([block(HEAD_ZH + LONG_EN)], { fullScan: false });
  await t.run();
  assert.equal(t.calls.length, 0, "不应重采样");
  const evs = events(t.stateDir).filter((e) => e.kind !== "apply");
  assert.ok(evs.some((e) => e.kind === "ok"), JSON.stringify(evs.map((e) => e.kind)));
});

test("密度防线+终审: 套话掩护（少量中文+英文正文）被拦下，判定链路 cjk→全文终审（stage=full）", async () => {
  const t = install([block("好的，我来 let me analyze the structure of this document\n" + LONG_EN_MULTILINE), block(ZH_RETRY)]);
  await t.run();
  assert.equal(t.calls.length, 1, "应重采样一次");
  const evs = events(t.stateDir).filter((e) => e.kind !== "apply");
  const retryEv = evs.find((e) => e.kind === "retry");
  assert.ok(retryEv, JSON.stringify(evs.map((e) => e.kind)));
  // 开头 3 个汉字即判 cjk（minHan 时刻窗口内全是中文），随后全文终审以英文占比判死
  assert.equal(retryEv.stage, "full");
});

test("loadConfig: cjkRatio/scanKeep/fullScan 归一", async () => {
  const { loadConfig } = await import("../lib/index.js");
  const dir = tempState();
  const cfg = loadConfig(null, { stateDir: dir, cjkRatio: 1.5, scanKeep: 100, fullScan: false });
  assert.equal(cfg.cjkRatio, 0.9, "cjkRatio clamp 到 [0,0.9]");
  assert.equal(cfg.scanKeep, 2048, "scanKeep clamp 到 [2048,65536]");
  assert.equal(cfg.fullScan, false);
  const cfg2 = loadConfig(null, { stateDir: dir });
  assert.equal(cfg2.fullScan, true, "默认开");
  assert.equal(cfg2.cjkRatio, 0.25);
  assert.equal(cfg2.scanKeep, 16384);
});
