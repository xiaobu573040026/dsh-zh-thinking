/**
 * v0.7.3 专项测试：日文假名判定 / retryHint 针对性样本 / byModel 空思考率与重采样成功率。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { classify, analyze, explain, retryHint, RETRY_HINT } from "../lib/judge.js";
import { summarize } from "../lib/stats.js";

// ---------------------------------------------------------------- judge：假名判定

test("judge: 日文思考（假名为主导）判 latin，与英文同路", () => {
  const jp = "まず、この問題を分析してみましょう。それから計算を進めていきます。";
  assert.equal(classify(jp), "latin");
});

test("judge: 中文思考偶尔引用假名（kana <= han）不误伤", () => {
  const zh = "我需要先看这首歌「はんぶん」的歌词含义，然后再决定怎么翻译更贴切自然一些。";
  assert.equal(classify(zh), "cjk");
});

test("judge: 纯假名短句（不足 minHan 不触发；假名达到阈值且无汉字 → latin）", () => {
  // 2 个假名低于默认阈值 3 ⇒ 不触发假名分支，走原有判定（pending）
  assert.equal(classify("はぶ"), "pending");
  // 4 个假名、无汉字 ⇒ latin
  assert.equal(classify("はんぶんを"), "latin");
});

test("judge: analyze 返回 kana 计数", () => {
  assert.equal(analyze("はんぶん").kana, 4);
  assert.equal(analyze("我需要先分析这个问题的边界条件").kana, 0);
});

test("judge: explain 对日文给出假名理由", () => {
  const jp = "まず、この問題を分析してみましょう。それから計算を進めていきます。";
  const e = explain(jp);
  assert.equal(e.verdict, "latin");
  assert.ok(e.reasons.some((r) => r.includes("假名") && r.includes("日文")), "理由要点名假名与日文: " + e.reasons.join(" | "));
});

// ---------------------------------------------------------------- retryHint：针对性样本

test("retryHint: 无样本时与 RETRY_HINT 一致（向后兼容）", () => {
  assert.equal(retryHint(""), RETRY_HINT);
  assert.equal(retryHint(undefined), RETRY_HINT);
  assert.equal(retryHint("   "), RETRY_HINT);
});

test("retryHint: 带样本时点名被丢弃的英文开头", () => {
  const hint = retryHint("The user wants a summary of the document");
  assert.ok(hint.includes("The user wants a summary of the document"), "必须包含原始样本");
  assert.ok(hint.includes("简体中文"), "必须保留目标语言要求");
  assert.ok(hint.includes("我需要先"), "必须保留正面示范");
});

test("retryHint: 超长样本截断到 40 字符", () => {
  const long = "A".repeat(120);
  const hint = retryHint(long);
  assert.ok(hint.includes("A".repeat(40)), "含截断后的 40 字符");
  assert.ok(!hint.includes("A".repeat(41)), "不含第 41 个字符");
});

// ---------------------------------------------------------------- stats：byModel 新字段

const MODEL_EVENTS = [
  // A 模型：2 次成功（1 首次 + 1 重采样后），1 次 retry，1 次空思考
  { kind: "retry", provider: "p1", model: "m1", at: 1700000000000, discarded: 100, firstSample: "Let me check" },
  { kind: "ok-after-retry", provider: "p1", model: "m1", at: 1700000001000, discarded: 0 },
  { kind: "retry", provider: "p1", model: "m1", at: 1700000002000, discarded: 50, firstSample: "First, look" },
  { kind: "ok", provider: "p1", model: "m1", at: 1700000003000, discarded: 0 },
  { kind: "empty-reasoning", provider: "p1", model: "m1", at: 1700000004000, discarded: 0, verdicts: [] },
];

test("stats: byModel 带 retryRate（重采样成功率）", () => {
  const s = summarize(MODEL_EVENTS);
  const m1 = s.byModel.find((m) => m.key === "p1/m1");
  assert.ok(m1, "必须有 p1/m1 桶");
  assert.equal(m1.retries, 2);
  assert.equal(m1.retryOk, 1);
  assert.equal(m1.retryRate, 0.5);
});

test("stats: byModel 带 emptyRate（空思考率）", () => {
  const s = summarize(MODEL_EVENTS);
  const m1 = s.byModel.find((m) => m.key === "p1/m1");
  assert.equal(m1.calls, 3); // ok + ok-after-retry + empty-reasoning（retry 不计 calls）
  assert.equal(m1.empty, 1);
  assert.equal(m1.emptyRate, 1 / 3);
});

test("stats: 无重采样的模型 retryRate 为 null", () => {
  const s = summarize([{ kind: "ok", provider: "p2", model: "m2", at: 1700000000000, discarded: 0 }]);
  const m2 = s.byModel.find((m) => m.key === "p2/m2");
  assert.equal(m2.retries, 0);
  assert.equal(m2.retryRate, null);
  assert.equal(m2.emptyRate, 0);
});
