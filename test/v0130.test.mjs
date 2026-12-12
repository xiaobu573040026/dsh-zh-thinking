import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { apply } from "../lib/index.js";

// v0.13.0 测试：D4 同轮多块漏检（旁路监视） + cooldown 路径截断

const ZH = "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。";
const EN = "Let me check whether the host allows re-dispatching inside the waterfall, then weigh the retry cost for every branch of this module carefully.";

function block(index, text, blockType) {
  const out = [{ type: "block-start", index, blockType }];
  for (let i = 0; i < text.length; i += 7) out.push({ type: "reasoning-delta", index, text: text.slice(i, i + 7) });
  out.push({ type: "block-end", index, block: { type: blockType, text } });
  return out;
}

function twoReasoning(z1, e2) {
  return [
    ...block(0, z1, "reasoning"),
    ...block(1, e2, "reasoning"),
    { type: "block-start", index: 2, blockType: "text" },
    { type: "text-delta", index: 2, text: "回答。" },
    { type: "block-end", index: 2, block: { type: "text", text: "回答。" } },
    { type: "usage", usage: {} },
    { type: "finish", reason: "stop" },
  ];
}

function makeCtx() {
  const listeners = new Map(); const services = {};
  const base = {
    logger: { info() {}, warn() {}, debug() {} },
    on(e, f) { listeners.set(e, f); return () => listeners.delete(e); },
    inject(deps, cb) { const sub = { ...base }; for (const d of deps) if (services[d]) sub[d] = services[d]; cb(sub); },
    effect(fn) { const d = fn(); return typeof d === "function" ? d : () => {}; },
    listeners, services,
  };
  return base;
}

function run(script, cfg = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-v0130-"));
  const ctx = makeCtx();
  ctx.services.llm = {
    stream(opts) {
      const s = async function* () { for (const c of script) yield c; };
      const L2 = ctx.listeners.get("llm/stream");
      return L2 ? L2(opts, s) : s();
    },
  };
  ctx.services.systemPrompt = { sections: [], section(e) { this.sections.push(e); return () => {}; } };
  apply(ctx, { stateDir, ...cfg });
  const lst = ctx.listeners.get("llm/stream");
  const opts = Object.freeze({ provider: "p", model: "m", reasoningEffort: "max", system: "BASE", purpose: "agent-loop" });
  const first = async function* () { for (const c of script) yield c; };
  const events = () => {
    const f = path.join(stateDir, "events.jsonl");
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  };
  return { run: async () => { const out = []; for await (const c of lst(opts, first)) out.push(c); return out; }, events };
}

// ── D4 ───────────────────────────────────────────────────────────────

test("v0.13.0 D4：首段中文 + 第二段英文 → 记 late-latin，且流原样透传（不擅自改行为）", async () => {
  const script = twoReasoning(ZH, EN);
  const r = run(script, { watchLateBlocks: true });
  const out = await r.run();
  const ev = r.events().find((e) => e.kind === "late-latin");
  assert.ok(ev, "必须记一条 late-latin（否则漏放永远不可见）");
  assert.ok(ev.blockChars > 0, "要带被漏放块的长度");
  assert.equal(out.length, script.length, "旁路监视不许改变透传（逐 chunk 相同）");
  const deltas = out.filter((c) => c.type === "reasoning-delta");
  assert.ok(deltas.length > 0, "第二段的 delta 仍要原样给下游");
});

test("v0.13.0 D4：watchLateBlocks=false 时不记账（默认与旧行为一致的那一档）", async () => {
  const script = twoReasoning(ZH, EN);
  const r = run(script, { watchLateBlocks: false });
  await r.run();
  assert.ok(!r.events().some((e) => e.kind === "late-latin"));
});

test("v0.13.0 D4：两段都是中文时不该误报 late-latin", async () => {
  const script = twoReasoning(ZH, "这段也是中文，继续分析 probeChars 与判据的边界情况。");
  const r = run(script, { watchLateBlocks: true });
  await r.run();
  assert.ok(!r.events().some((e) => e.kind === "late-latin"), "中文块不许被误报");
});

// ── cooldown 路径截断 ───────────────────────────────────────────────

test("v0.13.0：冷却期内 truncateDropped=true 也要截断（M1 的最后一个洞）", async () => {
  const english = [...block(0, EN, "reasoning"),
    { type: "block-start", index: 1, blockType: "text" },
    { type: "text-delta", index: 1, text: "ok" },
    { type: "block-end", index: 1, block: { type: "text", text: "ok" } },
    { type: "usage", usage: {} }, { type: "finish", reason: "stop" }];
  const r = run(english, { maxAttempts: 1, breaker: 1, cooldownMs: 600000, truncateDropped: true });
  await r.run(); // 第一次：gave-up 并进冷却
  const out2 = await r.run(); // 第二次：冷却期
  const kinds = r.events().map((e) => e.kind);
  assert.ok(kinds.includes("cooldown"), "第二次必须走冷却路径，实际 " + JSON.stringify(kinds));
  const tr = r.events().find((e) => e.kind === "truncated" && e.stage === "cooldown");
  assert.ok(tr, "冷却期内判英文也必须截断落盘");
  const deltas = out2.filter((c) => c.type === "reasoning-delta");
  assert.equal(deltas.length, 0, "冷却期截断后不该再有 reasoning-delta");
});

test("v0.13.0：冷却期 truncateDropped=false 时保持原样透传", async () => {
  const english = [...block(0, EN, "reasoning"),
    { type: "block-start", index: 1, blockType: "text" },
    { type: "text-delta", index: 1, text: "ok" },
    { type: "block-end", index: 1, block: { type: "text", text: "ok" } },
    { type: "usage", usage: {} }, { type: "finish", reason: "stop" }];
  const r = run(english, { maxAttempts: 1, breaker: 1, cooldownMs: 600000 });
  await r.run();
  const out2 = await r.run();
  const deltas = out2.filter((c) => c.type === "reasoning-delta");
  assert.ok(deltas.length > 0, "没开截断就必须原样透传");
  assert.ok(!r.events().some((e) => e.kind === "truncated"));
});
