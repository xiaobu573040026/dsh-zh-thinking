/**
 * Reasoning-language judge.
 *
 * Pure functions only — no I/O, no DSH imports — so it can be unit tested with
 * `node --test` and reused by any host runtime.
 *
 * The verdict is deliberately one-sided: we only claim "this is Latin/English
 * reasoning" when the evidence is unambiguous, because a false retry costs a
 * whole extra model call.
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

/** How hard we push on a retry; kept short and fixed so retries cannot drift. */
export const RETRY_HINT = [
  "你上一条回复的 reasoning 片段被判定为英文，已被整段丢弃并重新采样。",
  "这一次必须从 reasoning 的第一个字符起就用简体中文书写思考过程：",
  "禁止以 Let me / I need / The user / We should / First / Looking at / The task 等英文起句，",
  "也不要先写英文草稿再翻译。代码、命令、标识符、文件名和专有名词保持原样即可。",
].join("");
