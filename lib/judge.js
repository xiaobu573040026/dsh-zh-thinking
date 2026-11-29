/**
 * Reasoning-language judge.
 *
 * Pure functions only — no I/O, no DSH imports — so it can be unit tested with
 * `node --test` and reused by any host runtime.
 *
 * The verdict is deliberately one-sided: we only claim "this is Latin/English
 * reasoning" when the evidence is unambiguous, because a false retry costs a
 * whole extra model call.
 *
 * v0.5.0: added `explain()` — a human-readable verdict breakdown used by the
 * panel's "判定测试" tool. The core `classify()` logic is intentionally unchanged
 * (see ANCHOR A-070/A-071: the first-sentence strategy is empirically validated).
 */

const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;
const HAN_ALL = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/gu;

/** Strip the parts of a reasoning sample that are language-neutral. */
export function stripNoise(text) {
  return String(text ?? "")
    // fenced code blocks, including an unterminated tail
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    // inline code
    .replace(/`[^`\n]*`/g, " ")
    // urls
    .replace(/\b(?:https?|ftp):\/\/\S+/gi, " ")
    // windows + posix paths
    .replace(/\b[A-Za-z]:\\[^\s"'`]+/g, " ")
    .replace(/(?:^|\s)\/(?:[\w.-]+\/)+[\w.-]*/g, " ")
    // bare numbers / hex / ids
    .replace(/\b0x[0-9a-f]+\b/gi, " ")
    .replace(/\b\d+(?:\.\d+)*\b/g, " ")
    // json-ish punctuation runs
    .replace(/[{}[\]()<>|@#$%^&*_+=~\\/;:,.!?"'’“”—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Counts used by the verdict. */
export function analyze(text) {
  const raw = String(text ?? "");
  const hanMatches = raw.match(HAN_ALL);
  const han = hanMatches ? hanMatches.length : 0;
  const clean = stripNoise(raw);
  const words = clean.split(" ").filter((w) => /[A-Za-z]{2,}/.test(w));
  const latinLetters = (clean.match(/[A-Za-z]/g) || []).length;
  return { han, words: words.length, latinLetters, cleanLength: clean.length };
}

/**
 * @typedef {'cjk'|'latin'|'pending'|'exhausted'} Verdict
 *
 * cjk       - enough Han characters: accept, pass the stream through
 * latin     - confidently Latin-script prose: discard and re-sample
 * pending   - not enough evidence yet, keep buffering
 * exhausted - the probe window is used up without any clear signal: fail open
 */

/**
 * @param {string} text accumulated reasoning text of the current attempt
 * @param {{minHan?: number, probeChars?: number}} [opts]
 * @returns {Verdict}
 */
export function classify(text, opts = {}) {
  const minHan = opts.minHan ?? 3;
  const probeChars = opts.probeChars ?? 64;
  const { han, words, latinLetters, cleanLength } = analyze(text);

  if (han >= minHan) return "cjk";
  if (han === 0 && words >= 6 && latinLetters >= 24) return "latin";
  if (cleanLength >= probeChars) {
    // Window spent: any real prose this far in without a single Han character
    // is not Chinese thinking.
    return words >= 3 || latinLetters >= 24 ? "latin" : "exhausted";
  }
  return "pending";
}

/** True when `text` contains at least `minHan` Han characters (no window). */
export function hasHan(text, minHan = 3) {
  const m = String(text ?? "").match(HAN_ALL);
  return !!m && m.length >= minHan;
}

export { HAN };

/**
 * v0.5.0 — 人类可读的判定解释。用于面板「判定测试」：输入一段思考，
 * 立刻看到 verdict、四个计数和"为什么"。逻辑与 classify 完全一致，
 * 只是把判定路径翻译成中文说明，绝不引入第二套判定规则（防止两处漂移）。
 *
 * @param {string} text
 * @param {{minHan?: number, probeChars?: number}} [opts]
 * @returns {{verdict: string, han: number, words: number, latinLetters: number,
 *            cleanLength: number, minHan: number, probeChars: number,
 *            reasons: string[], action: string}}
 */
export function explain(text, opts = {}) {
  const minHan = opts.minHan ?? 3;
  const probeChars = opts.probeChars ?? 64;
  const info = analyze(text);
  const verdict = classify(text, { minHan, probeChars });
  const reasons = [];
  switch (verdict) {
    case "cjk":
      reasons.push(`汉字 ${info.han} 个 ≥ 阈值 ${minHan}，判为中文思考。`);
      break;
    case "latin":
      if (info.han === 0 && info.words >= 6 && info.latinLetters >= 24) {
        reasons.push(`无汉字 + 英文词 ${info.words} ≥ 6 + 字母 ${info.latinLetters} ≥ 24，明确英文。`);
      } else {
        reasons.push(`干净文本 ${info.cleanLength} ≥ 探测窗 ${probeChars} 且英文词 ${info.words} ≥ 3，窗口用尽仍无汉字。`);
      }
      break;
    case "exhausted":
      reasons.push(`干净文本 ${info.cleanLength} ≥ 探测窗 ${probeChars}，但英文特征不足，按"判不出"放行。`);
      break;
    default:
      reasons.push(`证据不足（干净文本 ${info.cleanLength} < 探测窗 ${probeChars}，汉字 ${info.han} < ${minHan}），继续攒字。`);
  }
  const action = {
    cjk: "放行，下游收到的流与无插件时一致",
    latin: "整段丢弃 + 带硬指令重新采样",
    pending: "暂不判定，扣住 chunk 继续读",
    exhausted: "fail-open 放行，绝不吞掉回答",
  }[verdict];
  return { verdict, ...info, minHan, probeChars, reasons, action };
}

/** How hard we push on a retry; kept short and fixed so retries cannot drift. */
export const RETRY_HINT = [
  "你上一条回复的 reasoning 片段被判定为英文，已被整段丢弃并重新采样。",
  "这一次必须从 reasoning 的第一个字符起就用简体中文书写思考过程：",
  "禁止以 Let me / I need / The user / We should / First / Looking at / The task 等英文起句，",
  "也不要先写英文草稿再翻译。代码、命令、标识符、文件名和专有名词保持原样即可。",
].join("");
