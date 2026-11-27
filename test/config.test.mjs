import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { DEFAULTS, loadConfig } from "../lib/index.js";

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-thinking-cfg-"));
}

test("loadConfig: 没有 patch 也没有 config.json 时用内置默认", () => {
  const stateDir = tmpState();
  const cfg = loadConfig({}, { stateDir });
  assert.equal(cfg.autoExpand, DEFAULTS.autoExpand);
  assert.equal(cfg.expandMode, DEFAULTS.expandMode);
  assert.equal(cfg.gate, DEFAULTS.gate);
  assert.equal(cfg.stateDir, stateDir);
});

test("loadConfig: 面板保存的 config.json 覆盖 profile patch（UI 开关重启后不回弹）", () => {
  const stateDir = tmpState();
  fs.writeFileSync(
    path.join(stateDir, "config.json"),
    JSON.stringify({ autoExpand: false, expandMode: "live", gate: false }),
    "utf8",
  );
  const cfg = loadConfig({}, { stateDir, autoExpand: true, expandMode: "all", gate: true });
  assert.equal(cfg.autoExpand, false);
  assert.equal(cfg.expandMode, "live");
  assert.equal(cfg.gate, false);
});

test("loadConfig: patch 覆盖内置默认（未被面板改过时）", () => {
  const stateDir = tmpState();
  const cfg = loadConfig({}, { stateDir, maxAttempts: 3, minHan: 8 });
  assert.equal(cfg.maxAttempts, 3);
  assert.equal(cfg.minHan, 8);
});

test("loadConfig: 数值越界被夹紧，坏 JSON 被忽略且不抛", () => {
  const stateDir = tmpState();
  fs.writeFileSync(path.join(stateDir, "config.json"), "{ not json", "utf8");
  const cfg = loadConfig({}, { stateDir, probeChars: 1, maxAttempts: 99 });
  assert.equal(cfg.probeChars, 16);
  assert.equal(cfg.maxAttempts, 4);
  assert.equal(cfg.autoExpand, DEFAULTS.autoExpand);
});

test("loadConfig: skipPurposes 归一化为字符串数组", () => {
  const stateDir = tmpState();
  const cfg = loadConfig({}, { stateDir, skipPurposes: [1, "summarize"] });
  assert.deepEqual(cfg.skipPurposes, ["1", "summarize"]);
});
