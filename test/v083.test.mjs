// v0.8.2：终审判据定稿回归。
//
// 判据来自真实数据而不是拍脑袋：本机 19360 条真实 reasoning 全文（DSH session 日志全量提取），
// 标注基准 = 汉字为 0 判「确定英文」（3444 条）、汉字 ≥400 判「确定中文」（3673 条）。
// 形制对比（真阳 / 假阳）：
//   share>=.5 单独           99.9% / 3.10%   ← v0.8.1，误杀 114 条中文长思考
//   share>=.5 && lineShare>=.7 99.9% / 0.00%  ← 定稿
//   + 汉字 ≥200 护栏          99.9% / 0.00%  ← 定稿（护栏把 han≥200 的假阳彻底清零）
// 取舍：漏放只是保持旧行为（英文思考透传），误杀却是把整段中文思考扔掉重采样，
// 直接触犯「不降智、不失真」硬约束 —— 宁漏勿杀。
import test from "node:test";
import assert from "node:assert/strict";

import { fullVerdict, fullStats, FULL_HAN_GUARD } from "../lib/judge.js";

const EN_LINE = (n) =>
  `Step ${n}: examine the connection pool and verify that the transaction middleware calls rollback on every failure path in this module.`;

test("FULL_HAN_GUARD 为 200（真机 3673 条 han>=400 中文样本零误杀的护栏值）", () => {
  assert.equal(FULL_HAN_GUARD, 200);
});

test("护栏优先：汉字够多时即使满屏英文行也判 release", () => {
  // 构造：200 个汉字 + 10 行纯英文。行占比 10/11 = 0.91、字符占比也高，
  // 但汉字绝对量已经证明这是中文思考（真机里这类样本是"中文正文里贴大段英文引用"）。
  const zh = Array.from({ length: 20 }, (_, i) => `第${i}步，我需要确认这里的边界条件是否成立。`).join("\n");
  const text = zh + "\n" + Array.from({ length: 10 }, (_, i) => EN_LINE(i)).join("\n");
  const r = fullStats(text);
  assert.ok(r.han >= FULL_HAN_GUARD, `样本汉字应 ≥${FULL_HAN_GUARD}，实际 ${r.han}`);
  assert.equal(r.verdict, "release", `护栏应放行，实际 ${r.verdict}（${r.why}）`);
  assert.match(r.why, /汉字 \d+ 个（≥200）/);
});

test("护栏边界：han=199 不触发护栏，han=200 触发", () => {
  const en = Array.from({ length: 10 }, (_, i) => EN_LINE(i)).join("\n");
  const make = (n) => "好".repeat(n) + "\n" + en;
  const below = fullStats(make(FULL_HAN_GUARD - 1));
  const at = fullStats(make(FULL_HAN_GUARD));
  assert.equal(below.han, FULL_HAN_GUARD - 1);
  assert.equal(at.han, FULL_HAN_GUARD);
  assert.equal(at.verdict, "release");
});

test("零汉字 + 足量英文判 latin（不依赖行占比）", () => {
  const r = fullStats(
    "Let me analyze the repository structure first and understand how the plugin loading mechanism works before making any changes to the configuration files.",
  );
  assert.equal(r.verdict, "latin");
  assert.equal(r.han, 0);
  assert.match(r.why, /零汉字/);
});

test("双判据：字符占比过半但行占比不足时放行（防空引号里少数超长英文行翻盘）", () => {
  // 1 行超长英文 + 4 行中文短行（每行都要 ≥16 字符才计入行数）：englishShare 会过半，但行占比只有 1/5。
  const text = [
    "我需要先确认这个模块的边界条件到底在哪里，然后再决定后续的处理顺序。",
    "接着要检查输入校验的部分是否漏掉了空值和超长字符串这两种情况。",
    "最后再统一复查一遍错误路径，确保每个分支都有明确的返回值和日志。",
    "还有一点要确认：这个函数在多线程下会不会出现竞态条件导致数据错乱。",
    "Let me also review the whole pipeline once more and make sure every branch returns the right value in the end to avoid a silent failure that nobody notices for weeks and weeks on end.",
  ].join("\n");
  const r = fullStats(text);
  assert.ok(r.englishShare > 0.5, `英文字符占比应过半，实际 ${r.englishShare}`);
  assert.ok(r.englishLineShare < 0.7, `英文行占比应 <0.7，实际 ${r.englishLineShare}`);
  assert.equal(r.verdict, "release", `行占比不足应放行，实际 ${r.verdict}（${r.why}）`);
});

test("双判据：行占比够但英文字母绝对量不足时放行", () => {
  // 3 行极短英文（每行 ≥16 字符但词少），英文字母总量可能 <100。
  const text = ["ok go now", "run it", "check file"].join("\n") + "\n我先看一下这个报错的具体位置在哪里。";
  const r = fullStats(text);
  assert.equal(r.verdict, "release", `证据不足应放行，实际 ${r.verdict}（${r.why}）`);
});

test("已知取舍：≤3 行的中英夹花样本放行（行占比噪声大，宁漏勿杀）", () => {
  const short = [
    "好的，我来分析一下这个问题的根源。",
    "",
    "Let me first examine the database schema and understand how the migration system works in this project. The main issue here is that the connection pool is not being released properly.",
  ].join("\n");
  const r = fullStats(short);
  assert.ok(r.lines <= 3, `样本行数应 ≤3，实际 ${r.lines}`);
  assert.ok(r.englishLineShare < 0.7, `英文行占比不足 0.7，实际 ${r.englishLineShare}`);
  // v0.9.0 修法 E 起：这条期望从 release 改成 latin，**不是放宽门槛，是判据换轨**。
  // 原判据（纯英文长行的字符占比 + 行占比）对 ≤3 行样本不敏感，只能显式"宁漏勿杀"；
  // 句段判据（连续英文句子段 ≥150 字符 且 ≥40%）恰好能判这种「一句中文套话 + 一整段英文」——
  // 而这正是 v0.8.0 想拦却拦不住、v0.9.0 用 747 块真实语料标定过的目标形态。
  // 汉字 15 个、英文 150+ 字符，人工看也是英文主导，判 latin 是对的。
  assert.equal(r.verdict, "latin", "修法 E 起此形态判 latin（原 release 是判据换轨前的取舍）");
  assert.equal(r.han < 100, true, "守卫条件：汉字 <100 才启用句段判据");
});

test("fullStats 诊断字段齐全：误杀可就地取证", () => {
  const r = fullStats(Array.from({ length: 8 }, (_, i) => EN_LINE(i)).join("\n") + "\n我看一下。");
  for (const key of ["verdict", "why", "han", "hanRatio", "latinLetters", "englishShare", "englishLineShare", "englishLines", "lines", "cleanLength"]) {
    assert.ok(key in r, `诊断字段缺 ${key}`);
  }
  assert.equal(typeof r.why, "string");
  assert.ok(r.why.length > 0);
  assert.equal(r.verdict, "latin");
  assert.ok(r.englishLines > 0);
  assert.ok(r.lines > 0);
});

test("过短正文一律 release（cleanLength<64 不进入终审）", () => {
  for (const t of ["", "Let me check.", "好的，我看一下。", EN_LINE(1).slice(0, 40)]) {
    assert.equal(fullVerdict(t), "release", `短文本应放行：${t.slice(0, 20)}`);
  }
});
