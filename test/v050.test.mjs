/**
 * v0.5.0 新功能专项测试：
 *   ① judge.explain() —— 判定解释（复用 classify，不搞第二套判定）
 *   ② summarize 新字段 —— emptyReasoning / daily[7] / byModel / recent / configSnapshots
 *   ③ 新增 API 路由 —— /health /judge /export /clear
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { explain, classify } from "../lib/judge.js";
import { summarize } from "../lib/stats.js";
import { mountApi, PREFIX } from "../lib/api.js";
import { apply } from "../lib/index.js";

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-v050-"));
}
function fakeWebServer() {
  const routes = new Map();
  return {
    routes,
    register(route) {
      routes.set(route.path, route.handler);
      return () => routes.delete(route.path);
    },
  };
}
function fakeReq({ method = "GET", url = "/", headers = {}, body = "" } = {}) {
  return {
    method, url, headers,
    on(event, listener) {
      if (event === "data" && body) listener(Buffer.from(body, "utf8"));
      if (event === "end") listener();
      return this;
    },
    destroy() {},
  };
}
function fakeRes() {
  const res = {
    status: 0, headers: {}, body: "",
    writeHead(status, headers) { res.status = status; res.headers = headers ?? {}; return res; },
    end(payload) { res.body = typeof payload === "string" ? payload : String(payload ?? ""); return res; },
    json() { return JSON.parse(res.body || "{}"); },
  };
  return res;
}
async function call(server, routePath, init) {
  const handler = server.routes.get(`${PREFIX}${routePath}`);
  assert.ok(handler, `route ${routePath} should be mounted`);
  const res = fakeRes();
  await handler(fakeReq(init), res);
  return res;
}

// ---------------------------------------------------------------- ① explain
test("explain: 中文思考 → cjk + 中文理由 + 放行动作", () => {
  const result = explain("我先看一下这个文件，然后一步步排查问题所在。");
  assert.equal(result.verdict, "cjk");
  assert.ok(result.han >= 3);
  assert.ok(result.reasons.length > 0 && /汉字/.test(result.reasons[0]));
  assert.match(result.action, /放行/);
});

test("explain: 英文思考 → latin + 丢弃重采样动作", () => {
  const result = explain("Let me look at the file and then write a small script to check the rhythm of it.");
  assert.equal(result.verdict, "latin");
  assert.ok(result.reasons.length > 0 && /英文|英语|字母/.test(result.reasons[0]));
  assert.match(result.action, /丢弃|重新采样/);
});

test("explain: verdict 与 classify 永远一致（不搞第二套判定）", () => {
  for (const text of ["中文思考一段话足够长", "Let me check this thing properly", "hi", ""]) {
    assert.equal(explain(text).verdict, classify(text), `不一致：${JSON.stringify(text)}`);
  }
});

test("explain: 返回完整计数字段", () => {
  const r = explain("Let me check the progress rhythm reminder and two new hypotheses today.");
  for (const key of ["han", "words", "latinLetters", "cleanLength", "minHan", "probeChars", "reasons", "action"]) {
    assert.ok(Object.prototype.hasOwnProperty.call(r, key), `缺字段 ${key}`);
  }
});

// ---------------------------------------------------------------- ② summarize 新字段
test("summarize: emptyReasoning 同时识别新事件与旧 inconclusive 空样本", () => {
  const stats = summarize([
    { t: "2026-11-28T01:00:00Z", kind: "empty-reasoning" },
    { t: "2026-11-28T01:01:00Z", kind: "inconclusive", verdicts: [{ verdict: "done" }], firstSample: "" },
    { t: "2026-11-28T01:02:00Z", kind: "ok", firstSample: "中文" },
  ]);
  assert.equal(stats.emptyReasoning, 2);
});

test("summarize: daily 固定 7 天且字段齐全", () => {
  const stats = summarize([{ t: new Date().toISOString(), kind: "ok", firstSample: "中文" }]);
  assert.equal(stats.daily.length, 7);
  for (const cell of stats.daily) {
    for (const key of ["date", "calls", "cjk", "latin", "empty", "rate"]) {
      assert.ok(Object.prototype.hasOwnProperty.call(cell, key), `daily 缺 ${key}`);
    }
  }
  const today = stats.daily[6];
  assert.equal(today.calls, 1);
  assert.equal(today.cjk, 1);
});

test("summarize: byModel 按 provider/model 分组并带中文率", () => {
  const stats = summarize([
    { t: "2026-11-28T01:00:00Z", kind: "ok", provider: "p1", model: "m1", firstSample: "中文" },
    { t: "2026-11-28T01:01:00Z", kind: "gave-up", provider: "p1", model: "m1", firstSample: "Let me check" },
    { t: "2026-11-28T01:02:00Z", kind: "ok", provider: "p2", model: "m2", firstSample: "好的" },
  ]);
  assert.equal(stats.byModel.length, 2);
  const m1 = stats.byModel.find((m) => m.key === "p1/m1");
  assert.ok(m1, "应有 p1/m1 分组");
  assert.equal(m1.calls, 2);
  assert.equal(m1.cjk, 1);
  assert.equal(m1.rate, 0.5);
});

test("summarize: recent 只收关键事件且按时间倒序", () => {
  const stats = summarize([
    { t: "2026-11-28T01:00:00Z", kind: "ok", firstSample: "中文" },
    { t: "2026-11-28T01:01:00Z", kind: "retry", firstSample: "Let me check" },
    { t: "2026-11-28T01:02:00Z", kind: "gave-up", firstSample: "I need this" },
  ]);
  assert.equal(stats.recent.length, 2); // retry + gave-up
  assert.equal(stats.recent[0].kind, "gave-up"); // 最新在前
  assert.equal(stats.recent[1].kind, "retry");
});

test("summarize: configSnapshots 收集 apply 的配置快照", () => {
  const stats = summarize([
    { t: "2026-11-28T01:00:00Z", kind: "apply", cfg: { gate: true, minHan: 3 } },
  ]);
  assert.equal(stats.configSnapshots.length, 1);
  assert.equal(stats.configSnapshots[0].cfg.gate, true);
});

// ---------------------------------------------------------------- ③ 新 API 路由
test("mountApi: /health 返回在线状态与注入的 runtime", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  const runtime = { streak: 0, cooldownUntil: 0, cooldownRemainingMs: 0 };
  const dispose = mountApi(server, { stateDir, version: "0.5.0", getRuntime: () => runtime });
  const res = await call(server, "/health");
  assert.equal(res.status, 200);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.version, "0.5.0");
  assert.deepEqual(payload.runtime, runtime);
  assert.equal(payload.config.gate, true);
  dispose();
});

test("mountApi: POST /judge 返回判定与解释", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  const dispose = mountApi(server, { stateDir, getConfig: () => ({ minHan: 3, probeChars: 64 }) });
  const res = await call(server, "/judge", {
    method: "POST",
    body: JSON.stringify({ text: "Let me look at the rhythm of the file and write a script." }),
  });
  assert.equal(res.status, 200);
  const payload = res.json();
  assert.equal(payload.verdict, "latin");
  assert.ok(Array.isArray(payload.reasons) && payload.reasons.length > 0);
  assert.ok(payload.action);
  dispose();
});

test("mountApi: /export 导出全部事件并能解析", async () => {
  const stateDir = tmpState();
  fs.writeFileSync(
    path.join(stateDir, "events.jsonl"),
    [{ kind: "ok" }, { kind: "retry" }].map((e) => JSON.stringify(e)).join("\n") + "\n",
    "utf8",
  );
  const server = fakeWebServer();
  const dispose = mountApi(server, { stateDir, version: "0.5.0" });
  const res = await call(server, "/export");
  assert.equal(res.status, 200);
  assert.match(res.headers["content-disposition"], /attachment/);
  const payload = res.json();
  assert.equal(payload.count, 2);
  assert.equal(payload.events.length, 2);
  dispose();
});

// ---------------------------------------------------------------- ④ 斜杠命令
function commandCtx(config = {}) {
  const listeners = new Map();
  const services = {};
  const base = {
    logger: { info() {}, warn() {}, debug() {} },
    on(event, fn) { listeners.set(event, fn); return () => listeners.delete(event); },
    inject(deps, callback) {
      const sub = { ...base };
      for (const dep of deps) if (services[dep]) sub[dep] = services[dep];
      callback(sub);
    },
    effect(fn) { return typeof fn === "function" ? fn() : fn; },
    listeners,
    services,
  };
  return base;
}

test("apply: 注册 /zh-thinking 命令且 status 返回实时状态", () => {
  const stateDir = tmpState();
  const ctx = commandCtx();
  let registered = null;
  ctx.services.commands = {
    register(def) { registered = def; return () => {}; },
  };
  apply(ctx, { stateDir, gate: true, prompt: true, breaker: 3 });
  assert.ok(registered, "必须注册命令");
  assert.equal(registered.name, "zh-thinking");
  assert.match(registered.description, /zh-thinking/);
  const result = registered.handler({ rawInput: "status" });
  assert.equal(result.kind, "success");
  assert.match(result.text, /中文思考闸门：开/);
  assert.match(result.text, /提示词注入：开/);
  assert.match(result.text, /状态目录/);
});

test("apply: 命令 on/off 改写运行状态（下一次调用生效）", () => {
  const stateDir = tmpState();
  const ctx = commandCtx();
  let registered = null;
  ctx.services.commands = { register(def) { registered = def; return () => {}; } };
  apply(ctx, { stateDir, gate: true, prompt: true });
  let result = registered.handler({ rawInput: "off" });
  assert.equal(result.kind, "success");
  assert.match(result.text, /关闭/);
  // 配置文件应已被写入 gate=false
  const written = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
  assert.equal(written.gate, false);
  result = registered.handler({ rawInput: "on" });
  assert.match(result.text, /开启/);
  const written2 = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
  assert.equal(written2.gate, true);
});

test("apply: command=false 时不注册命令", () => {
  const stateDir = tmpState();
  const ctx = commandCtx();
  let registered = null;
  ctx.services.commands = { register(def) { registered = def; return () => {}; } };
  apply(ctx, { stateDir, command: false });
  assert.equal(registered, null);
});

test("mountApi: POST /clear 需要确认，确认后归档并清空", async () => {
  const stateDir = tmpState();
  const file = path.join(stateDir, "events.jsonl");
  fs.writeFileSync(file, JSON.stringify({ kind: "ok" }) + "\n", "utf8");
  const server = fakeWebServer();
  const dispose = mountApi(server, { stateDir });

  // 未确认 → 400
  let res = await call(server, "/clear", { method: "POST", body: JSON.stringify({}) });
  assert.equal(res.status, 400);
  assert.equal(res.json().error, "confirmation-required");
  assert.ok(fs.readFileSync(file, "utf8").length > 0, "未确认时不能清空");

  // 确认 → 归档 + 清空
  res = await call(server, "/clear", { method: "POST", body: JSON.stringify({ confirm: true }) });
  assert.equal(res.status, 200);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.ok(payload.archived && payload.archived.startsWith("events.clear-"));
  assert.equal(fs.readFileSync(file, "utf8"), "");
  const archives = fs.readdirSync(stateDir).filter((n) => n.startsWith("events.clear-"));
  assert.equal(archives.length, 1);
  dispose();
});
