// v0.8.4：诊断闭环 —— 终审"凭什么判死"要能被看到。
//
// 背景：v0.8.2 起 index.js 在 full 拦截事件上写 fullWhy（汉字数/占比/纯英文句字符占比/行占比），
// 但 stats.recent 没透传，面板于是只能看到"被判死"看不到"凭凭什么判死"；
// bin/report.mjs 还停在 v0.6 的字段，终端里看不到空思考块、终审拦截、按模型分布。
// 这两条一起补，判定结果才真正可自查。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { summarize } from "../lib/stats.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.dirname(here);

function tmpState() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "zh-v084b-"));
}

const fullWhySample = {
  verdict: "latin",
  han: 37,
  hanRatio: 0.11,
  englishShare: 0.83,
  englishLineShare: 0.86,
  englishLines: 6,
  lines: 7,
  latinLetters: 640,
  cleanLength: 336,
  why: "纯英文长行占 6/7 行（86%），字符占比 83%，判为英文主导",
};

test("recent 透传 fullWhy（终审诊断不再丢失）", () => {
  const stats = summarize([
    { kind: "retry", stage: "full", provider: "p", model: "m", discarded: 336, firstSample: "我需要", fullWhy: fullWhySample },
  ]);
  const row = stats.recent[0];
  assert.equal(row.kind, "retry");
  assert.equal(row.stage, "full");
  assert.ok(row.fullWhy, "recent 必须带 fullWhy");
  assert.equal(row.fullWhy.verdict, "latin");
  assert.equal(row.fullWhy.han, 37);
  assert.equal(row.fullWhy.englishLineShare, 0.86);
  assert.equal(row.fullWhy.lines, 7);
  assert.match(row.fullWhy.why, /英文主导/);
});

test("没有 fullWhy 的事件 newer 字段为 null，不制造空对象", () => {
  const stats = summarize([{ kind: "retry", stage: "head", provider: "p", model: "m", firstSample: "Let me" }]);
  assert.equal(stats.recent[0].fullWhy, null);
});

test("fullWhy 数值字段被规整：缺字段归零、非数字归零、why 截断 300 字符", () => {
  const stats = summarize([
    {
      kind: "gave-up",
      stage: "full",
      provider: "p",
      model: "m",
      fullWhy: { verdict: "latin", han: "37", englishShare: null, lines: undefined, why: "x".repeat(500) },
    },
  ]);
  const why = stats.recent[0].fullWhy;
  assert.equal(why.han, 37, "字符串数字应被转成数字");
  assert.equal(why.englishShare, 0, "null 归零");
  assert.equal(why.lines, 0, "undefined 归零");
  assert.equal(why.why.length, 300, "why 截断到 300");
  assert.equal(why.verdict, "latin");
});

test("CLI 报告输出 v0.7/v0.8 口径与按模型分布", () => {
  const dir = tmpState();
  const events = [
    { t: new Date().toISOString(), kind: "ok", provider: "workbuddy", model: "cn:test-model" },
    { t: new Date().toISOString(), kind: "retry", stage: "full", provider: "workbuddy", model: "cn:test-model", discarded: 300, firstSample: "我需要" },
    { t: new Date().toISOString(), kind: "empty-reasoning", provider: "workbuddy", model: "cn:empty-model" },
  ];
  fs.writeFileSync(path.join(dir, "events.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + "\n", "utf8");
  const out = execFileSync(process.execPath, [path.join(pkgRoot, "bin", "report.mjs"), "--dir", dir], { encoding: "utf8" });
  for (const needle of ["空思考块", "重采样成功率", "终审拦截（full）", "丢弃字符估算 token", "按模型", "近 7 天", "cn:test-model"]) {
    assert.ok(out.includes(needle), `CLI 输出缺 ${needle}`);
  }
  // 列顺序：调用 / 中文 / 空思考 / 重采样 / 终审
  assert.match(out, /cn:test-model\s+1\s+1\s+0\s+1\s+1/, "按模型行应带上重采样 1 次与终审 1 次");
});
