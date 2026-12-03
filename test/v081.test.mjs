// v0.8.1 回归：全文终审拦截（stage:"full"）必须能被统计聚合，且 /stats 不能因此 500。
// 背景：v0.8.0 在 stats.js 里把自增写成未声明的容器变量，真机一旦拦到"中文开头+英文正文"
// 就让 GET /zh-thinking/api/stats 抛 ReferenceError（HTTP 500），整个面板连带变瞎。
// 105 条测试全绿却没抓到，原因是没有任何一条事件带 stage:"full" —— 本文件专门补上这条路径。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { summarize } from "../lib/stats.js";
import { mountApi, PREFIX } from "../lib/api.js";

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-"));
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
    method,
    url,
    headers,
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
    status: 0,
    headers: {},
    body: "",
    writeHead(status, headers) {
      res.status = status;
      res.headers = headers ?? {};
      return res;
    },
    end(payload) {
      res.body = typeof payload === "string" ? payload : String(payload ?? "");
      return res;
    },
    json() {
      return JSON.parse(res.body || "{}");
    },
  };
  return res;
}

async function call(server, routePath, reqInit) {
  const handler = server.routes.get(`${PREFIX}${routePath}`);
  assert.ok(handler, `route ${routePath} should be mounted`);
  const res = fakeRes();
  await handler(fakeReq(reqInit), res);
  return res;
}

function iso(offsetMs = 0) {
  return new Date(Date.now() + offsetMs).toISOString();
}

/** 典型 v0.8.0 现场：先 full 终审拦下，再重采样成功。 */
function fullRetryEvents() {
  return [
    { t: iso(-4000), kind: "retry", stage: "full", provider: "workbuddy", model: "cn:deepseek-v4.1-flash", discarded: 2100, firstSample: "我先看一下架构。 The user wants me to refactor the module" },
    { t: iso(-3000), kind: "ok-after-retry", provider: "workbuddy", model: "cn:deepseek-v4.1-flash" },
    { t: iso(-2000), kind: "retry", stage: "head", provider: "workbuddy", model: "cn:glm-5.4", discarded: 320, firstSample: "Let me check the config" },
    { t: iso(-1000), kind: "gave-up", provider: "workbuddy", model: "cn:glm-5.4" },
  ];
}

// ---------------------------------------------------------------------------
// 聚合层
// ---------------------------------------------------------------------------

test("summarize: stage=full 的 retry 不抛错并计入 fullRetries", () => {
  const s = summarize(fullRetryEvents());
  assert.equal(s.retries, 2);
  assert.equal(s.fullRetries, 1, "只有 stage=full 的那次算终审拦截");
});

test("summarize: 没有终审事件时 fullRetries 是 0 而不是 undefined", () => {
  const s = summarize([{ t: iso(), kind: "ok", provider: "p", model: "m" }]);
  assert.equal(s.fullRetries, 0);
  assert.ok(Object.prototype.hasOwnProperty.call(s, "fullRetries"), "字段必须在返回对象里恒存在，面板才不会显示 NaN");
});

test("summarize: byModel 按模型拆出 fullRetries", () => {
  const s = summarize(fullRetryEvents());
  const flash = s.byModel.find((b) => b.key === "workbuddy/cn:deepseek-v4.1-flash");
  const glm = s.byModel.find((b) => b.key === "workbuddy/cn:glm-5.4");
  assert.equal(flash.fullRetries, 1);
  assert.equal(flash.retries, 1);
  assert.equal(glm.fullRetries, 0, "head 阶段的重采样不算终审");
  assert.equal(glm.retries, 1);
});

test("summarize: recent 保留 stage，供事件流区分「开头英文」与「中途转英文」", () => {
  const s = summarize(fullRetryEvents());
  const full = s.recent.find((e) => e.kind === "retry" && e.stage === "full");
  assert.ok(full, "终审拦截必须出现在最近事件里");
  assert.match(String(full.firstSample), /The user wants me/);
});

// ---------------------------------------------------------------------------
// HTTP 层（真机 500 的复现点）
// ---------------------------------------------------------------------------

test("GET /stats: 日志里存在 stage=full 事件时仍返回 200（v0.8.0 在此 500）", async () => {
  const stateDir = tmpState();
  const lines = fullRetryEvents().map((e) => JSON.stringify(e)).join("\n") + "\n";
  fs.writeFileSync(path.join(stateDir, "events.jsonl"), lines, "utf8");

  const server = fakeWebServer();
  mountApi(server, { stateDir, version: "0.8.1" });
  const res = await call(server, "/stats");

  assert.equal(res.status, 200, `期望 200，实际 ${res.status}：${res.body.slice(0, 160)}`);
  const body = res.json();
  assert.equal(body.ok, true);
  assert.equal(body.stats.fullRetries, 1);
  assert.equal(body.stats.retries, 2);
});

test("GET /stats: 全零日志（空文件）不因新字段报错", async () => {
  const stateDir = tmpState();
  fs.writeFileSync(path.join(stateDir, "events.jsonl"), "", "utf8");

  const server = fakeWebServer();
  mountApi(server, { stateDir, version: "0.8.1" });
  const res = await call(server, "/stats");

  assert.equal(res.status, 200);
  const body = res.json();
  assert.equal(body.stats.calls, 0);
  assert.equal(body.stats.fullRetries, 0);
  assert.equal(body.stats.retrySuccessRate, null);
});

test("GET /stats: 历史日志（v0.7.x，无 stage 字段）照常聚合", async () => {
  const stateDir = tmpState();
  const legacy = [
    { t: iso(-3000), kind: "retry", provider: "workbuddy", model: "cn:deepseek-v4.1-flash", discarded: 480, firstSample: "The task requires me to" },
    { t: iso(-2000), kind: "ok-after-retry", provider: "workbuddy", model: "cn:deepseek-v4.1-flash" },
  ]
    .map((e) => JSON.stringify(e))
    .join("\n") + "\n";
  fs.writeFileSync(path.join(stateDir, "events.jsonl"), legacy, "utf8");

  const server = fakeWebServer();
  mountApi(server, { stateDir, version: "0.8.1" });
  const res = await call(server, "/stats");

  assert.equal(res.status, 200);
  const body = res.json();
  assert.equal(body.stats.fullRetries, 0, "旧事件没有 stage，不能算终审");
  assert.equal(body.stats.retries, 1);
  assert.equal(body.stats.retrySuccessRate, 1);
});
