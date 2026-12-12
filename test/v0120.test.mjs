import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { apply } from "../lib/index.js";

// v0.12.0 测试：M1 落盘截断（truncateDropped）
//
// 问题（COMPARE.md §1.4 D1）：DSH 把历史 reasoning 原样发回模型。判死但仍要落盘的英文思考
// 会进会话历史 ⇒ 下一轮模型看到「英文思考是被接受的范例」。13.9 天累计 2,139,123 字符。
// 修法：gave-up 路径把 reasoning-delta 丢掉、block-end 正文换成摘要 —— 不动其他任何 chunk。

const EN = "Let me check whether the host allows re-dispatching inside the waterfall, then weigh the retry cost.";
const ZH = "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。";

function split(text) {
  const out = [];
  for (let i = 0; i < text.length; i += 7) out.push(text.slice(i, i + 7));
  return out;
}

function blocksOf(text) {
  return [
    { type: "block-start", index: 0, blockType: "reasoning" },
    ...split(text).map((t) => ({ type: "reasoning-delta", index: 0, text: t })),
    { type: "block-end", index: 0, block: { type: "reasoning", text } },
    { type: "block-start", index: 1, blockType: "text" },
    { type: "text-delta", index: 1, text: "回答。" },
    { type: "block-end", index: 1, block: { type: "text", text: "回答。" } },
    { type: "usage", usage: { inputTokens: 1, outputTokens: 1 } },
    { type: "finish", reason: "stop" },
  ];
}

function makeCtx() {
  const listeners = new Map();
  const services = {};
  const base = {
    logger: { info() {}, warn() {}, debug() {} },
    on(e, f) { listeners.set(e, f); return () => listeners.delete(e); },
    inject(deps, cb) { const sub = { ...base }; for (const d of deps) if (services[d]) sub[d] = services[d]; cb(sub); },
    effect(fn) { const d = fn(); return typeof d === "function" ? d : () => {}; },
    listeners, services,
  };
  return base;
}

async function collect(it) { const out = []; for await (const c of it) out.push(c); return out; }

function runWith(text, cfg = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-m1-"));
  const ctx = makeCtx();
  const script = blocksOf(text);
  const llm = {
    stream(opts) {
      const s = async function* () { for (const c of script) yield c; };
      const L = ctx.listeners.get("llm/stream");
      return L ? L(opts, s) : s();
    },
  };
  ctx.services.llm = llm;
  ctx.services.systemPrompt = { sections: [], section(e) { this.sections.push(e); return () => {}; } };
  apply(ctx, { stateDir, maxAttempts: 1, ...cfg });
  const L = ctx.listeners.get("llm/stream");
  const opts = Object.freeze({ provider: "p", model: "m", reasoningEffort: "max", system: "BASE", purpose: "agent-loop" });
  const first = async function* () { for (const c of script) yield c; };
  return {
    out: collect(L(opts, first)),
    events: () => {
      const f = path.join(stateDir, "events.jsonl");
      if (!fs.existsSync(f)) return [];
      return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
  };
}

test("v0.12.0 M1：truncateDropped=true 时 reasoning-delta 全部不落盘", async () => {
  const { out } = runWith(EN, { truncateDropped: true });
  const chunks = await out;
  const deltas = chunks.filter((c) => c.type === "reasoning-delta");
  assert.equal(deltas.length, 0, "被判英文的 reasoning-delta 不许落盘");
});

test("v0.12.0 M1：reasoning 块尾的正文换成摘要，且摘要里带丢弃字符数", async () => {
  const { out } = runWith(EN, { truncateDropped: true });
  const chunks = await out;
  const end = chunks.find((c) => c.type === "block-end" && c.block?.type === "reasoning");
  assert.ok(end, "reasoning 的 block-end 必须还在（结构不能塌）");
  assert.match(end.block.text, /已省略 \d+ 字符英文思考/, "正文应换成摘要，实际：" + end.block.text);
  assert.ok(!end.block.text.includes("Let me"), "摘要里不许残留英文原文");
});

test("v0.12.0 M1：正文块 / 工具块 / usage / finish 一个字节都不许动", async () => {
  const { out } = runWith(EN, { truncateDropped: true });
  const chunks = await out;
  const textDelta = chunks.find((c) => c.type === "text-delta");
  const textEnd = chunks.find((c) => c.type === "block-end" && c.block?.type === "text");
  assert.equal(textDelta.text, "回答。");
  assert.equal(textEnd.block.text, "回答。");
  assert.ok(chunks.some((c) => c.type === "usage"));
  assert.ok(chunks.some((c) => c.type === "finish"));
});

test("v0.12.0 M1：truncateDropped=true 时记一条 truncated 事件", async () => {
  const r = runWith(EN, { truncateDropped: true });
  const chunks = await r.out;
  assert.ok(chunks.length > 0);
  const ev = r.events().find((e) => e.kind === "truncated");
  assert.ok(ev, "必须记 truncated 事件（否则用户永远不知道历史被改写了）");
  assert.equal(ev.truncated, true, "truncated 表示这次落盘被截断，不是 buffered 改写数");
  assert.ok(ev.discarded > 0);
  assert.ok("bufferedRewritten" in ev, "要能分清「buffered 改写」与「drain 截断」两个数");
});

test("v0.12.0 M1：默认 false 时行为与 v0.11.0 完全一致（delta 全在、正文原文）", async () => {
  const r = runWith(EN);
  const chunks = await r.out;
  const deltas = chunks.filter((c) => c.type === "reasoning-delta");
  assert.ok(deltas.length > 0, "默认不许截断");
  const end = chunks.find((c) => c.type === "block-end" && c.block?.type === "reasoning");
  assert.equal(end.block.text, EN);
  assert.ok(!r.events().some((e) => e.kind === "truncated"));
});

test("v0.12.0 M1：中文思考永远不受影响（截断只作用于判死的英文段）", async () => {
  const r = runWith(ZH, { truncateDropped: true });
  const chunks = await r.out;
  const deltas = chunks.filter((c) => c.type === "reasoning-delta");
  assert.ok(deltas.length > 0, "中文思考必须原样落盘");
  const end = chunks.find((c) => c.type === "block-end" && c.block?.type === "reasoning");
  assert.equal(end.block.text, ZH);
  assert.ok(!r.events().some((e) => e.kind === "truncated"));
});
