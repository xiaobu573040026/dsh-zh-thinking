import test from "node:test";
import assert from "node:assert/strict";

import { classify, analyze, fullStats, MIN_HEAD_EVIDENCE } from "../lib/judge.js";

// v0.11.0 判据换轨测试（A-382 的修法）。
//
// 一句话：head 判据必须是**单调**的 —— 只允许随着文本变长越来越确定，
// 不允许「先判死、再发现其实有中文」。三条根因各自有对应用例：
//   ① cjkRatio 非单调（占比随文本增长下降）→ 撤掉 head 的占比门槛
//   ② 零汉字分支没有最小证据量 → 加 MIN_HEAD_EVIDENCE
//   ③ 零汉字分支不看中文标点 → 加 cjkPunct === 0 条件（区分「路径刚被剥」与「真全英文」）

test("v0.11.0 head 单调：有 minHan 个汉字就判 cjk，与 cjkRatio / probeChars 无关", () => {
  const t = "我需要先确认宿主是否允许重试";
  for (const opts of [{}, { cjkRatio: 0.9 }, { cjkRatio: 0 }, { probeChars: 16 }, { probeChars: 4096 }]) {
    assert.equal(classify(t, opts), "cjk", "opts=" + JSON.stringify(opts));
  }
});

test("v0.11.0 head 单调：同一文本按 1..64 逐字符增长时，一旦判 cjk 就不会再变回 latin", () => {
  const t = "先看 lib/index.js 的 probe 分支，确认 probeChars 与 cjkRatio 的默认值，再核对 test/gate.test.mjs。";
  let sawCjk = false;
  for (let i = 1; i <= t.length; i += 1) {
    const v = classify(t.slice(0, i));
    if (v === "cjk") sawCjk = true;
    if (sawCjk) assert.equal(v, "cjk", "第 " + i + " 个字符处从 cjk 退回了 " + v + "（非单调）");
  }
});

test("v0.11.0 中文标点证据：路径被剥掉、汉字还没出现的空窗期不许判死", () => {
  // 真实样本形态（T10S205）：开头一长串路径被 stripNoise 剥掉，只剩「（1855B）。」这类中文标点。
  const t = "work/dsh-zh-thinking/package.json 存在（1855B）。";
  assert.ok(analyze(t).cjkPunct > 0, "样本必须含中文标点，否则测的不是这件事");
  assert.notEqual(classify(t), "latin", "有中文标点就不许在 head 判英文");
});

test("v0.11.0 短英文句仍要判 latin（最小证据量不能把真英文也放过）", () => {
  const short = "Let me check the profile directory first and see what is installed.";
  assert.ok(analyze(short).cjkPunct === 0, "样本不该含中文标点");
  assert.ok(analyze(short).cleanLength >= MIN_HEAD_EVIDENCE, "样本要够最小证据量");
  assert.equal(classify(short), "latin");
});

test("v0.11.0 最小证据量以下的纯英文：判 pending（等块尾终审），不抢跑", () => {
  const tiny = "Let me check.";
  assert.equal(classify(tiny), "pending", "太短的样本不该在 head 下结论");
});

test("v0.11.0 explain 与 classify 不分叉：同一文本两个入口给同一 verdict", async () => {
  const { explain } = await import("../lib/judge.js");
  const samples = [
    "我需要先确认宿主是否允许重试",
    "Let me check the profile directory first and see what is installed.",
    "work/x/package.json 存在（1855B）。",
    "我先看",
  ];
  for (const s of samples) {
    assert.equal(explain(s).verdict, classify(s), "样本：" + s.slice(0, 20));
  }
});
