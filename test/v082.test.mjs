// v0.8.2：按模型分桶的字段完整性回归
// 复现路径：某模型第一次出现走 CALL_KINDS 路径建桶 → 之后才有 stage:"full" 的 retry
// v0.8.1 在这种顺序下 byModel.fullRetries 是 NaN（JSON 里变 null）。
import test from "node:test";
import assert from "node:assert/strict";
import { summarize, parseEvents } from "../lib/stats.js";

const call = (provider, model, t) => ({ t, kind: "ok", provider, model });
const fullRetry = (provider, model, t, discarded = 200) => ({
  t,
  kind: "retry",
  provider,
  model,
  stage: "full",
  discarded,
  firstSample: "我需要接着检查这个函数。",
});

test("v0.8.2: CALL_KINDS 先建桶、retry(stage:full) 后到 → fullRetries 是有限数", () => {
  const s = summarize([
    call("p", "m", "2026-12-03T10:00:00.000Z"), // 先建桶（v0.8.1 的漏路径）
    fullRetry("p", "m", "2026-12-03T10:00:01.000Z"),
    fullRetry("p", "m", "2026-12-03T10:00:02.000Z"),
  ]);
  const m = s.byModel.find((x) => x.key === "p/m");
  assert.ok(m, "该模型必须出现在 byModel");
  assert.equal(Number.isFinite(m.fullRetries), true, `fullRetries 必须是有限数，实测 ${m.fullRetries}`);
  assert.equal(m.fullRetries, 2, "两次终审拦截都要记上");
  assert.equal(m.retries, 2);
  assert.equal(s.fullRetries, 2);
});

test("v0.8.2: retry 先建桶、CALL_KINDS 后到 → 字段同样完整", () => {
  const s = summarize([
    fullRetry("p", "m2", "2026-12-03T10:00:00.000Z"),
    call("p", "m2", "2026-12-03T10:00:01.000Z"),
  ]);
  const m = s.byModel.find((x) => x.key === "p/m2");
  assert.equal(m.fullRetries, 1);
  assert.equal(m.retries, 1);
  assert.equal(m.calls, 1);
});

test("v0.8.2: 从未有终审拦截的模型 fullRetries 是 0（不是 undefined/null）", () => {
  const s = summarize([call("p", "m3", "2026-12-03T10:00:00.000Z")]);
  const m = s.byModel.find((x) => x.key === "p/m3");
  assert.equal(m.fullRetries, 0);
  assert.notEqual(m.fullRetries, undefined);
  // JSON 序列化后不能出现 null —— 面板拿到 null 会显示 "null"
  assert.equal(JSON.parse(JSON.stringify(s)).byModel.find((x) => x.key === "p/m3").fullRetries, 0);
});

test("v0.8.2: head 阶段与 gave-up 都不计 fullRetries", () => {
  const s = summarize([
    { t: "2026-12-03T10:00:00.000Z", kind: "retry", provider: "p", model: "m4", stage: "head", discarded: 100 },
    { t: "2026-12-03T10:00:01.000Z", kind: "gave-up", provider: "p", model: "m4", discarded: 50 },
  ]);
  assert.equal(s.fullRetries, 0);
  assert.equal(s.retries, 1);
  assert.equal(s.byModel.find((x) => x.key === "p/m4").fullRetries, 0);
});

test("v0.8.2: 真实日志形状（多模型混合顺序）无 NaN 泄漏", () => {
  const lines = [
    call("workbuddy", "cn:hy4std", "2026-12-03T09:00:00.000Z"),
    call("workbuddy", "cn:hy4std", "2026-12-03T09:00:01.000Z"),
    fullRetry("workbuddy", "cn:hy4std", "2026-12-03T09:00:02.000Z", 11835),
    call("workbuddy", "cn:deepseek-v4.1-flash", "2026-12-03T09:00:03.000Z"),
    fullRetry("workbuddy", "cn:deepseek-v4.1-flash", "2026-12-03T09:00:04.000Z", 1917),
    { t: "2026-12-03T09:00:05.000Z", kind: "ok", provider: "workbuddy", model: "cn:minimax-m3.1-flash" },
  ];
  const events = parseEvents(lines.map((e) => JSON.stringify(e)).join("\n"));
  const s = summarize(events, { now: Date.parse("2026-12-03T12:00:00.000Z") });
  for (const m of s.byModel) {
    assert.equal(Number.isFinite(m.fullRetries), true, `${m.key} 的 fullRetries=${m.fullRetries}`);
    assert.equal(Number.isFinite(m.retries), true, `${m.key} 的 retries=${m.retries}`);
  }
  assert.equal(s.byModel.find((m) => m.key === "workbuddy/cn:hy4std").fullRetries, 1);
  assert.equal(s.byModel.find((m) => m.key === "workbuddy/cn:deepseek-v4.1-flash").fullRetries, 1);
  assert.equal(s.byModel.find((m) => m.key === "workbuddy/cn:minimax-m3.1-flash").fullRetries, 0);
  assert.equal(s.fullRetries, 2);
});
