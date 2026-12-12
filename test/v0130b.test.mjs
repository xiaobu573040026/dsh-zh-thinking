import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { apply, loadConfig } from "../lib/index.js";

// v0.13.0 测试：真 A/B（arm 分流） + 三重关闭开关

const ZH = "我需要先确认宿主是否允许在 waterfall 里重新发起请求，然后判断重试的成本。";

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

function blocks(text) {
  const out = [{ type: "block-start", index: 0, blockType: "reasoning" }];
  for (let i = 0; i < text.length; i += 7) out.push({ type: "reasoning-delta", index: 0, text: text.slice(i, i + 7) });
  out.push({ type: "block-end", index: 0, block: { type: "reasoning", text } });
  out.push({ type: "block-start", index: 1, blockType: "text" }, { type: "text-delta", index: 1, text: "ok" }, { type: "block-end", index: 1, block: { type: "text", text: "ok" } });
  out.push({ type: "usage", usage: {} }, { type: "finish", reason: "stop" });
  return out;
}

function install(cfg = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-ab-"));
  const ctx = makeCtx();
  const script = blocks(ZH);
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
  return {
    stateDir, ctx,
    call: async () => { const first = async function* () { for (const c of script) yield c; }; for await (const _ of lst(opts, first)) { /* drain */ } },
    events: () => {
      const f = path.join(stateDir, "events.jsonl");
      if (!fs.existsSync(f)) return [];
      return fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
    },
  };
}

test("v0.13.0 A/B：两条臂按调用序号交替，事件带 arm 与实际 probeChars", async () => {
  const r = install({ abProbeChars: [64, 512] });
  await r.call();
  await r.call();
  await r.call();
  const evs = r.events().filter((e) => e.arm);
  assert.equal(evs.length, 3, "三次调用都要带 arm");
  assert.deepEqual(evs.map((e) => e.arm), ["a", "b", "a"], "必须严格交替");
  assert.deepEqual(evs.map((e) => e.armProbeChars), [64, 512, 64]);
});

test("v0.13.0 A/B：不开时事件里没有 arm（默认零侵入）", async () => {
  const r = install({});
  await r.call();
  const evs = r.events().filter((e) => e.kind !== "apply");
  assert.ok(!evs.some((e) => e.arm), "没开 A/B 就不许出现 arm");
});

test("v0.13.0 三重开关：环境变量 DSH_ZH_THINKING_OFF=1 直接关掉（不改配置）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-off-"));
  const prev = process.env.DSH_ZH_THINKING_OFF;
  process.env.DSH_ZH_THINKING_OFF = "1";
  try {
    const cfg = loadConfig(null, { stateDir: dir });
    assert.equal(cfg.enabled, false);
    assert.equal(cfg.offReason, "env");
  } finally {
    if (prev === undefined) delete process.env.DSH_ZH_THINKING_OFF; else process.env.DSH_ZH_THINKING_OFF = prev;
  }
});

test("v0.13.0 三重开关：文件哨兵 <stateDir>/off 存在即关（加载失败时的最后逃生口）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-off-"));
  fs.writeFileSync(path.join(dir, "off"), "1");
  const cfg = loadConfig(null, { stateDir: dir });
  assert.equal(cfg.enabled, false);
  assert.equal(cfg.offReason, "file");
});

test("v0.13.0 三重开关：三者都不触发时保持启用", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zh-off-"));
  const cfg = loadConfig(null, { stateDir: dir });
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.offReason, "");
});
