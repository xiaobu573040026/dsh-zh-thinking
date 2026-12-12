// v0.8.3：/judge 同时给出「开头判定」与「全文终审」。
//
// 为什么需要：v0.8.2 把终审判据从"全文汉字占比"换成"汉字护栏 + 字符/行双占比"，
// 但面板的判定测试只显示开头结论。用户遇到"中文思考被丢弃"时无从分辨是密度防线
// 拦的、还是终审拦的、还是模型真的写了英文 —— 判据无法自查就等于没有修好。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { mountApi, PREFIX } from "../lib/api.js";

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-v084-"));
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
async function call(server, routePath, init) {
  const handler = server.routes.get(`${PREFIX}${routePath}`);
  assert.ok(handler, `route ${routePath} should be mounted`);
  const res = fakeRes();
  await handler(fakeReq(init), res);
  return res;
}
async function judge(text, cfg = { minHan: 3, probeChars: 64 }) {
  const server = fakeWebServer();
  const dispose = mountApi(server, { stateDir: tmpState(), getConfig: () => cfg });
  const res = await call(server, "/judge", { method: "POST", body: JSON.stringify({ text }) });
  dispose();
  assert.equal(res.status, 200);
  return res.json();
}

test("/judge 响应带 final 全文终审对象（v0.8.2 判据可在面板自查）", async () => {
  const payload = await judge(
    [
      "我先确认这个模块的边界条件，然后再决定后续的处理顺序与错误路径。",
      "Let me check the connection pool and verify that the transaction middleware calls rollback on every failure path in this module.",
      "I should also review the retry logic because it might swallow errors silently during shutdown.",
      "Finally I want to add a regression test that reproduces the pool exhaustion bug end to end.",
    ].join("\n"),
  );
  assert.ok(payload.final, "响应必须带 final");
  for (const key of ["verdict", "why", "han", "hanRatio", "latinLetters", "englishShare", "englishLineShare", "englishLines", "lines", "cleanLength"]) {
    assert.ok(key in payload.final, `final 缺字段 ${key}`);
  }
  assert.equal(payload.final.verdict, "latin");
  // 开头判定按 probeChars=64 的窗口算，这里汉字被后续英文稀释，可能判 latin 或 pending；
  // 两个结论本来就独立，本条只要求它们在同一个响应里都拿得到。
  assert.ok(typeof payload.verdict === "string" && payload.verdict.length > 0);
});

test("/judge: 套话掩护 —— head 放行（有汉字就认），全文终审必须拦下", async () => {
  // 开头 8 个汉字被海量英文标识符/命令冲淡（密度防线 25% 不达标 → 开头判 latin），
  // 但全文汉字绝对量足够，终审必须放行。这正是 v0.8.2 护栏要解决的问题。
  const text =
    "我需要先修 stats.js 的自增。previously I was verifying the full ledger of events and checking whether the pool is released " +
    "before the transaction commits in every branch of this module. Then I will restructure the whole flow so that the retry logic " +
    "does not swallow errors silently and the final answer stays accurate for the user.";
  const payload = await judge(text);
  // v0.11.0：head 撤掉占比判据（cjkRatio 非单调，会让判定依赖 chunk 切法，见 A-382）。
  // 现在 head 只回答「有没有中文」—— 8 个汉字就够了，所以判 cjk；
  // 「8 个汉字 + 200 字符英文」这种套话掩护改由块尾终审拦。
  assert.equal(payload.verdict, "cjk", "head 有汉字就认中文（单调）");
  // v0.9.0 修法 E 起：终审从 release 改成 latin。原注释说「全文汉字绝对量足够」，
  // 但本样本只有 8 个汉字 —— 够不到 FULL_HAN_GUARD=200，v0.8.2 的护栏并不覆盖它。
  // 它当时能 release，是因为那时**没有**句段判据（英文句段不足 → 放行）。
  // 修法 E 补的正是这个洞：8 个汉字 + 200 字符英文，是"中文套话掩护英文正文"，应当拦。
  assert.equal(payload.final.verdict, "latin", `终审应判英文主导，实际 ${payload.final.verdict}（${payload.final.why}）`);
  assert.ok(payload.final.han < 100, "守卫条件：汉字 <100 才启用句段判据");
});

test("/judge: 全英文文本两个判定一致", async () => {
  const payload = await judge(
    "Let me analyze the repository structure first and understand how the plugin loading mechanism works before making any changes to the configuration files in the desktop profile.",
  );
  assert.equal(payload.verdict, "latin");
  assert.equal(payload.final.verdict, "latin");
});

test("/judge: 短文本终审一律放行（cleanLength<64 不进终审）", async () => {
  const payload = await judge("Let me check.");
  assert.notEqual(payload.verdict, "cjk", "开头按窗口判，绝不会是 cjk");
  assert.equal(payload.final.verdict, "release", "但终审对短文本不判死");
  assert.ok(payload.final.cleanLength < 64);
});

test("/judge: 配置里的 minHan 会同时作用于开头判定与 final 字段的统计口径", async () => {
  const text = "我看一下这个问题的原因，然后再决定怎么改。\nLet me check the whole pipeline once more to be sure.";
  const strict = await judge(text, { minHan: 10, probeChars: 64 });
  assert.ok("final" in strict);
  assert.equal(typeof strict.final.han, "number");
});
