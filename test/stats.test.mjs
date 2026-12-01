import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openerOf, parseEvents, summarize } from "../lib/stats.js";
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

async function call(server, path, reqInit) {
  const handler = server.routes.get(`${PREFIX}${path}`);
  assert.ok(handler, `route ${path} should be mounted`);
  const res = fakeRes();
  await handler(fakeReq(reqInit), res);
  return res;
}

test("summarize: 空事件返回零值而不是 NaN", () => {
  const stats = summarize([]);
  assert.equal(stats.calls, 0);
  assert.equal(stats.firstSentenceChineseRate, null);
  assert.equal(stats.finalChineseRate, null);
  assert.deepEqual(stats.topOpeners, []);
});

test("summarize: 首句中文 / 重采样后中文 / 两次都英文 分别计数", () => {
  const events = [
    { t: "2026-11-28T01:00:00.000Z", kind: "ok", attempts: 1, discarded: 0, firstSample: "我先看" },
    { t: "2026-11-28T01:05:00.000Z", kind: "retry", attempts: 1, firstSample: "Let me check" },
    { t: "2026-11-28T01:05:03.000Z", kind: "ok-after-retry", attempts: 2, discarded: 120, firstSample: "Let me check" },
    { t: "2026-11-28T01:10:00.000Z", kind: "gave-up", attempts: 2, discarded: 200, firstSample: "I need to inspect" },
    { t: "2026-11-28T01:11:00.000Z", kind: "no-reasoning", attempts: 1 },
  ];
  const stats = summarize(events);
  assert.equal(stats.calls, 4); // retry 不算一次调用
  assert.equal(stats.retries, 1);
  assert.equal(stats.firstOk, 1);
  assert.equal(stats.okAfterRetry, 1);
  assert.equal(stats.gaveUp, 1);
  assert.equal(stats.withReasoning, 3);
  assert.equal(stats.discardedChars, 320);
  assert.equal(stats.firstSentenceChineseRate, 1 / 3);
  assert.equal(stats.finalChineseRate, 2 / 3);
  assert.equal(stats.byKind["no-reasoning"], 1);
  // topOpeners 只统计被丢弃的尝试（retry + gave-up），各 1 次，按字母序排列
  const openers = Object.fromEntries(stats.topOpeners.map((entry) => [entry.opener, entry.count]));
  assert.deepEqual(openers, { "i need": 1, "let me": 1 });
  assert.equal(stats.topOpeners.length, 2);
});

test("openerOf: 剥掉代码块、路径、行内代码后再取前两个词", () => {
  assert.equal(openerOf("```js\nconst a = 1\n```\nLooking at lib/foo.ts"), "looking at");
  assert.equal(openerOf("C:\\Users\\x\\a.js 里面 First we Need"), "first we");
  assert.equal(openerOf(""), "");
  assert.equal(openerOf(undefined), "");
});

test("parseEvents: 坏行被跳过，好行保留", () => {
  const text = '{"kind":"ok"}\nnot-json\n\n{"kind":"apply"}\n{"kind":';
  const events = parseEvents(text);
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, "ok");
});

test("mountApi: 注册 8 条路由并返回聚合统计", async () => {
  const stateDir = tmpState();
  fs.writeFileSync(
    path.join(stateDir, "events.jsonl"),
    [
      { t: "2026-11-28T01:00:00.000Z", kind: "ok", firstSample: "好" },
      { t: "2026-11-28T01:01:00.000Z", kind: "retry", firstSample: "Let me look" },
      { t: "2026-11-28T01:01:02.000Z", kind: "ok-after-retry", discarded: 42, firstSample: "Let me look" },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n",
    "utf8",
  );

  const server = fakeWebServer();
  const dispose = mountApi(server, { stateDir, version: "0.2.0" });
  assert.equal(server.routes.size, 8);

  const res = await call(server, "/stats");
  assert.equal(res.status, 200);
  const payload = res.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.version, "0.2.0");
  assert.equal(payload.stats.calls, 2);
  assert.equal(payload.stats.okAfterRetry, 1);

  dispose();
  assert.equal(server.routes.size, 0);
});

test("mountApi: 跨站 Origin 被拒（403）", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  mountApi(server, { stateDir });
  const res = await call(server, "/stats", {
    headers: { origin: "https://evil.example", host: "127.0.0.1:63249" },
  });
  assert.equal(res.status, 403);
  assert.equal(res.json().error, "cross-origin");
});

test("mountApi: POST /config 只接受白名单键，写进 stateDir/config.json", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  mountApi(server, { stateDir });

  const res = await call(server, "/config", {
    method: "POST",
    headers: { host: "127.0.0.1:63249", "content-type": "application/json" },
    body: JSON.stringify({ autoExpand: false, expandMode: "live", evil: "x" }),
  });
  assert.equal(res.status, 200);
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "config.json"), "utf8"));
  assert.equal(saved.autoExpand, false);
  assert.equal(saved.expandMode, "live");
  assert.equal(saved.evil, undefined);

  const read = await call(server, "/config");
  assert.equal(read.json().config.autoExpand, false);
});

test("mountApi: POST /probe 追加到 probe.jsonl", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  mountApi(server, { stateDir });

  const res = await call(server, "/probe", {
    method: "POST",
    headers: { host: "127.0.0.1:63249" },
    body: JSON.stringify({ kind: "survey", hits: [{ tag: "button", aria: "false" }], note: "hello" }),
  });
  assert.equal(res.status, 200);
  const lines = fs.readFileSync(path.join(stateDir, "probe.jsonl"), "utf8").trim().split("\n");
  assert.equal(lines.length, 1);
  const record = JSON.parse(lines[0]);
  assert.equal(record.kind, "survey");
  assert.equal(record.hits.length, 1);
  assert.equal(record.note, "hello");
});

test("mountApi: /events 支持 limit", async () => {  const stateDir = tmpState();
  fs.writeFileSync(
    path.join(stateDir, "events.jsonl"),
    [1, 2, 3, 4, 5].map((n) => JSON.stringify({ kind: "ok", n })).join("\n"),
    "utf8",
  );
  const server = fakeWebServer();
  mountApi(server, { stateDir });
  const res = await call(server, "/events", { url: `${PREFIX}/events?limit=2` });
  const payload = res.json();
  assert.equal(payload.total, 5);
  assert.deepEqual(
    payload.events.map((e) => e.n),
    [4, 5],
  );
});

test("mountApi: GET /config 返回宿主注入的生效配置（面板看到的是真实闸门状态）", async () => {
  const stateDir = tmpState();
  const server = fakeWebServer();
  mountApi(server, {
    stateDir,
    getConfig: () => ({ autoExpand: true, expandMode: "live", gate: true, probeChars: 64 }),
  });
  const res = await call(server, "/config");
  const config = res.json().config;
  assert.equal(config.expandMode, "live");
  assert.equal(config.gate, true);
  assert.equal(config.probeChars, 64);
});


test("summarize v0.7：retrySuccessRate 与 discardedTokensEst", () => {
  const events = [
    { kind: "retry", t: "2026-12-01T01:00:00Z", firstSample: "Let me analyze", discarded: 100 },
    { kind: "ok-after-retry", t: "2026-12-01T01:00:10Z" },
    { kind: "retry", t: "2026-12-01T02:00:00Z", discarded: 50 },
    { kind: "gave-up", t: "2026-12-01T02:00:10Z", discarded: 50 },
    { kind: "ok", t: "2026-12-01T00:00:00Z" },
  ];
  const s = summarize(events, { now: new Date("2026-12-01T03:00:00Z") });
  assert.equal(s.retries, 2);
  assert.equal(s.okAfterRetry, 1);
  assert.equal(s.retrySuccessRate, 0.5, "重采样成功率 = okAfterRetry / retries");
  assert.equal(s.discardedChars, 200);
  assert.equal(s.discardedTokensEst, 150, "token 估算 = 字符数 × 0.75");
});

test("summarize v0.7：没有 retry 时 retrySuccessRate 为 null（面板显示 —）", () => {
  const s = summarize([{ kind: "ok", t: "2026-12-01T00:00:00Z" }], { now: new Date("2026-12-01T03:00:00Z") });
  assert.equal(s.retries, 0);
  assert.equal(s.retrySuccessRate, null);
});
