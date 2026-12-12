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
// v0.7.3: 日文假名（平假名/片假名）。思考以假名为主导（kana > han）时按"非中文"处理，
// 与英文走同一条丢弃重采样路径。中文思考里偶尔引用的少量假名（kana <= han）不受影响。
const KANA_ALL = /[\u3040-\u30FF\u31F0-\u31FF]/gu;
// v0.7.4：韩语谚文（音节块 + 兼容字母 + 组合字母）。谚文主导（hangul > han）时按"非中文"处理。
const HANGUL_ALL = /[\uAC00-\uD7AF\u1100-\u11FF\u3130-\u318F]/gu;
// v0.11.0：中文标点。它是「这段文本是中文」的强信号，而且**不依赖汉字出现的位置** ——
// 用来区分两种「当下零汉字」：①路径刚被 stripNoise 剥掉、汉字还没进来的空窗期
// （真实样本 T10S205 里有「（1855B）。」）；②真的全英文（短英文句一个中文标点都没有）。
// 只列标点，不列全角字母数字，避免把全角 ASCII 误算成中文证据。
const CJK_PUNCT_ALL = /[\u3001\u3002\u3008-\u3011\u3014-\u301F\uFF01\uFF08\uFF09\uFF0C\uFF1A\uFF1B\uFF1F\uFF5E\u2018\u2019\u201C\u201D\u300A\u300B\u300C\u300D]/gu;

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
  const kanaMatches = raw.match(KANA_ALL);
  const kana = kanaMatches ? kanaMatches.length : 0;
  const hangulMatches = raw.match(HANGUL_ALL);
  const hangul = hangulMatches ? hangulMatches.length : 0;
  const clean = stripNoise(raw);
  const words = clean.split(" ").filter((w) => /[A-Za-z]{2,}/.test(w));
  const latinLetters = (clean.match(/[A-Za-z]/g) || []).length;
  const cjkPunctMatches = raw.match(CJK_PUNCT_ALL);
  const cjkPunct = cjkPunctMatches ? cjkPunctMatches.length : 0;
  return { han, kana, hangul, cjkPunct, words: words.length, latinLetters, cleanLength: clean.length };
}

/**
 * v0.10.0：head 阶段（classify）判 latin 时的原因码。
 *
 * 为什么补这一层：v0.9.0 的事件里只有 full / full-tail 阶段带 fullWhy，
 * head 阶段判死的事件啥都有没有 —— 而 v0.8.4 之后几乎所有 retry 都来自 head 阶段
 * （COMPARE.md §1.3：12-04→12-11 全部 retry 来自 head）。等于最常发生的那条路径
 * 一个诊断字段都没有。本函数与 classify() 的分支顺序一一对应。
 *
 * 码表：head-hangul / head-kana / head-zero-han / head-window-spent / head-latin
 */
export function headCode(text, opts = {}) {
  const minHan = opts.minHan ?? 3;
  const probeChars = opts.probeChars ?? 256;
  const a = analyze(text);
  if (a.hangul >= minHan && a.hangul > a.han) return "head-hangul";
  if (a.kana >= minHan && a.kana > a.han) return "head-kana";
  if (a.han === 0 && a.words >= 6 && a.latinLetters >= 24) return "head-zero-han";
  if (a.cleanLength >= probeChars) return "head-window-spent";
  return "head-latin";
}

/**
 * v0.10.0：把 fullStats() 的判定压成一个机器可读的单码，供事件日志按原因分组统计。
 *
 * 为什么需要它：v0.9.0 的事件里只有中文长句 why（人读）—— 想回答「retry 里有多少是
 * english-run 造成的」只能正则匹配中文文案，改一次措辞统计就静默归零。
 * 本函数与 fullStats() 的判据一一对应；test/v0100.test.mjs 有交叉断言防漂移。
 *
 * 码表：
 *   short         cleanLength < 64，fullStats 不做判定（极短块一律放行）
 *   han-guard     汉字 >= FULL_HAN_GUARD，护栏放行
 *   zero-han      零汉字 + 字母 >= 24 → 判 latin
 *   english-lines 纯英文长行双占比命中（字符 >= 50% 且 行 >= 70% 且 字母 >= 100）→ 判 latin
 *   english-run   连续英文句子段命中（>= 150 字符 且 >= 40%）→ 判 latin
 *   cjk-body      有汉字但英文特征不足 → 放行
 *   unknown       结构不符（防御分支，正常路径不会出现）
 */
export function whyCode(fs) {
  if (!fs || typeof fs !== "object") return "unknown";
  const cleanLength = Number(fs.cleanLength);
  if (!Number.isFinite(cleanLength)) return "unknown";
  if (cleanLength < 64) return "short";
  if (Number(fs.han) >= FULL_HAN_GUARD) return "han-guard";
  if (Number(fs.han) === 0 && Number(fs.latinLetters) >= 24) return "zero-han";
  if (Number(fs.englishShare) >= 0.5 && Number(fs.englishLineShare) >= 0.7 && Number(fs.latinLetters) >= 100) {
    return "english-lines";
  }
  if (fs.verdict === "latin") return "english-run";
  return "cjk-body";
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
  const probeChars = opts.probeChars ?? 256; // v0.9.0：与 index.js DEFAULTS 对齐，避免两处默认值漂移
  // v0.11.0：cjkRatio 在 head 阶段**已退役**（保留参数只为兼容调用方与 explain 文案）。
  // 原因见下面 cjk 判定处的注释（A-382）。
  const { han, kana, hangul, cjkPunct, words, latinLetters, cleanLength } = analyze(text);

  // v0.7.3：日文思考（假名为主导）按非中文处理，走与英文相同的丢弃重采样路径。
  // 中文思考偶尔引用少量假名（kana <= han）不会被误伤。
  if (hangul >= minHan && hangul > han) return "latin"; // v0.7.4：韩文思考
  if (kana >= minHan && kana > han) return "latin";
  // v0.11.0：head 判据只回答「有没有中文」，不再看汉字占比。
  //
  // 为什么撤掉占比（A-382 实测）：cjkRatio = han/cleanLength 随文本增长**非单调** ——
  // 同一段文本在 168 字符处占比达标、到 175 字符处跌破 0.25，判据就在 cjk 与 pending
  // 之间闪烁；而 probe 采取「首次非 pending 即定论」，于是**取样点由 chunk 粒度决定**：
  // 同一段真实思考按 7 字符切片判中文、按 11 字符切片判英文（T9S189 / T10S205 实测）。
  //
  // 现在 han >= minHan 直接判 cjk —— 这个条件单调（汉字只增），所以判定与分片无关。
  // 「几个汉字 + 大段英文」的套话掩护不再由 head 负责，改由块尾 fullStats 兜底：
  // probe 判出 cjk 后仍会扣到 block-end，用行占比 + 句段判据（han<100 时启用）终审。
  // 这样 head 永远不会因为「占比暂时不够」而误杀中文，全文终审也不会因此漏放英文。
  if (han >= minHan) return "cjk";
  // v0.11.0：零汉字判死也要有最小证据量。
  //
  // 原来这里是 `han === 0 && words >= 6 && latinLetters >= 24` —— 只要当下一个汉字都没有、
  // 英文特征够了就判死。问题是「当下没有汉字」不等于「这段思考没有中文」：真实文本
  // （如 "work/xxx/package.json 存在（1855B）。…"）开头一长串路径被 stripNoise 剥掉，
  // 汉字要到第 40 个字符之后才出现；分片越细，越容易在那个空窗期命中 —— 同一段文本
  // step=1 判 latin、step=7 判 cjk（T10S205 实测，whyCode=head-zero-han）。
  // 现在要求至少攒够 MIN_HEAD_EVIDENCE 个干净字符才允许下这个结论。
  // v0.11.0：零汉字判死必须同时满足「没有任何中文标点」。
  // 中文标点不依赖汉字出现的位置，所以它能把「路径刚被剥、汉字还没进来」的空窗期
  // 与「真的全英文」分开 —— 前者有「（1855B）。」，后者一个中文标点都没有。
  const minEvidence = opts.minHeadEvidence ?? MIN_HEAD_EVIDENCE;
  if (
    han < minHan &&
    cjkPunct === 0 &&
    cleanLength >= Math.min(probeChars, minEvidence) &&
    words >= 6 &&
    latinLetters >= 24
  ) {
    return "latin";
  }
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
  const probeChars = opts.probeChars ?? 256;
  const cjkRatio = opts.cjkRatio ?? 0.25;
  const info = analyze(text);
  const verdict = classify(text, { minHan, probeChars, cjkRatio });
  const pct = (x) => `${Math.round(x * 100)}%`;
  const ratio = info.han / Math.max(1, info.cleanLength);
  const reasons = [];
  // v0.9.0：文案必须逐条对应 classify 里真正没满足的那个条件。
  // 旧实现把所有 pending 都写成「汉字 N < minHan」，实测出现过 han=3 / minHan=3 时
  // 输出「汉字 3 < 3」的假解释（真正的未满足项是占比 10% < 25%），
  // 用户照着调 minHan 却发现不生效 —— 面板给出的解释必须能被验证。
  switch (verdict) {
    case "cjk":
      if (info.han >= FULL_HAN_GUARD) {
        reasons.push(`汉字 ${info.han} 个 ≥ 汉字护栏 ${FULL_HAN_GUARD}，直接判为中文思考（占比 ${pct(ratio)} 不再参与判定）。`);
      } else {
        reasons.push(`汉字 ${info.han} 个 ≥ 阈值 ${minHan}，且占比 ${pct(ratio)} ≥ 密度阈值 ${pct(cjkRatio)}，判为中文思考。`);
      }
      break;
    case "latin":
      if (info.hangul >= minHan && info.hangul > info.han) {
        reasons.push(`谚文 ${info.hangul} 个 > 汉字 ${info.han} 个，判为韩文思考（非简体中文）。`);
      } else if (info.kana >= minHan && info.kana > info.han) {
        reasons.push(`假名 ${info.kana} 个 > 汉字 ${info.han} 个，判为日文思考（非简体中文）。`);
      } else if (info.han === 0 && info.words >= 6 && info.latinLetters >= 24) {
        reasons.push(`无汉字 + 英文词 ${info.words} ≥ 6 + 字母 ${info.latinLetters} ≥ 24，明确英文。`);
      } else if (info.cleanLength >= probeChars) {
        reasons.push(
          info.han < minHan
            ? `窗口用尽：干净文本 ${info.cleanLength} ≥ 探测窗 ${probeChars}，汉字 ${info.han} < ${minHan}，英文词 ${info.words} 个 / 字母 ${info.latinLetters} 个，判为英文思考。`
            : `窗口用尽：干净文本 ${info.cleanLength} ≥ 探测窗 ${probeChars}，汉字 ${info.han} 个但占比 ${pct(ratio)} < 密度阈值 ${pct(cjkRatio)}，英文词 ${info.words} 个 / 字母 ${info.latinLetters} 个，判为英文思考。`,
        );
      } else {
        reasons.push(`汉字 ${info.han} 个 < 阈值 ${minHan}，且英文词 ${info.words} ≥ 6、字母 ${info.latinLetters} ≥ 24，明确英文。`);
      }
      break;
    case "exhausted":
      reasons.push(
        `窗口用尽：干净文本 ${info.cleanLength} ≥ 探测窗 ${probeChars}，但英文特征不足（英文词 ${info.words} < 3 且字母 ${info.latinLetters} < 24），按"判不出"放行。`,
      );
      break;
    default: {
      const why = [];
      if (info.han < minHan) why.push(`汉字 ${info.han} 个 < 阈值 ${minHan}`);
      else if (ratio < cjkRatio) why.push(`汉字占比 ${pct(ratio)} < 密度阈值 ${pct(cjkRatio)}`);
      if (info.cleanLength < probeChars) why.push(`干净文本 ${info.cleanLength} < 探测窗 ${probeChars}`);
      reasons.push(`证据不足（${why.length ? why.join("，") : "尚未采集到足够证据"}），继续攒字。`);
    }
  }
  const action = {
    cjk: "放行，下游收到的流与无插件时一致",
    latin: "整段丢弃 + 带硬指令重新采样",
    pending: "暂不判定，扣住 chunk 继续读",
    exhausted: "fail-open 放行，绝不吞掉回答",
  }[verdict];
  return { verdict, ...info, minHan, probeChars, reasons, action };
}

/**
 * v0.7.3：重采样硬指令模板。带上被判英文的具体开头样本（≤40 字符）做针对性反馈——
 * 泛泛的禁令实测重采样成功率只有 ~43%，点名样本让模型明确知道"刚才错在哪"。
 * @param {string} [sample] 被丢弃思考的开头样本（可为空）
 */
/**
 * v0.8.0 全文终审：整段思考（stripNoise 后）以英文主导时判 latin，否则放行。
 * 判据（保守，宁放行不误杀）：干净字符 ≥ 64 且 汉字占比 < cjkRatio 且 ASCII 字母 ≥ fullMinLatin(100)。
 * 空文本/极短文本一律 release（由 probe 先拦空文本走 done，不会到这里）。
 */
/**
 * v0.8.2 终审护栏：汉字数 ≥ 此值一律判为中文思考（终审放行）。
 *
 * 实测依据（本机 19360 条真实 reasoning 全文，来自 DSH session 日志）：
 * - 汉字 ≥400 的"确定中文"样本 3673 条，旧判据（正文汉字占比 <25%）误杀 114 条（3.1%），
 *   这些是被代码/路径/命令/工具输出拉低汉字占比的中文长思考。
 * - 加这条护栏后误杀降为 0；同批样本上真英文（零汉字）仍拦下 99.4%。
 *
 * 取舍原则：漏放只是保持旧行为（英文思考透传），误杀却是把整段中文思考扔掉重采样，
 * 直接触犯"不降智、不失真"的硬约束 —— 所以宁漏勿杀。
 */
export const FULL_HAN_GUARD = 200;

/**
 * v0.11.0：head 阶段判「英文」所需的最小干净字符数。
 *
 * 为什么需要它：判据必须单调 —— 只允许随着文本变长「越来越确定」，不允许
 * 「先判死、再发现其实有中文」。零汉字分支原来没有任何最小证据量，于是
 * 「路径被剥掉、汉字还没出现」的空窗期会被当成英文（T10S205 实测：
 * 同一段文本 step=1 判 latin、step=7 判 cjk）。
 *
 * 取值 48 是扫出来的（work/tmp/min-scan.mjs 扫 0/32/48/56/64/72/80/96 八档）：
 * - <48：真实样本 T10S205 在细粒度分片下仍会先判 latin（空窗期没被中文标点挡住之前就判死了）；
 * - 64：有一句 63 字符的英文思考被判 pending（漏放）；
 * - 72+：六条短英文句里有五条被判 pending（漏放）。
 * 48 是唯一同时满足「T10S205 六种分片全 cjk」与「六条短英文全 latin」的取值。
 * 注意它必须与上面的 cjkPunct 条件配合才成立 —— 单靠最小证据量无法区分这两类文本
 * （短英文句的干净长度 63~74 与空窗期长度重叠）。
 */
export const MIN_HEAD_EVIDENCE = 48;

/**
 * v0.8.2 结果诊断字段：
 * - verdict      'latin' | 'release'
 * - why          中文说明（进事件日志的 fullWhy，误杀可就地取证）
 * - han/hanRatio 汉字数与占正文比
 * - latinLetters 英文字母数
 * - englishShare 纯英文长行占正文的字符比
 * - englishLineShare 纯英文长行占总行数比（行级判据，抗超长引用干扰）
 */
export function fullStats(text, opts = {}) {
  const raw = String(text ?? "");
  const info = analyze(raw);
  const minLatin = typeof opts.fullMinLatin === "number" && opts.fullMinLatin > 0 ? opts.fullMinLatin : 100;
  const scan = englishLineScan(raw);
  const hanRatio = info.han / Math.max(1, info.cleanLength);
  const lineShare = scan.lines > 0 ? scan.englishLines / scan.lines : 0;
  const pct = (x) => Math.round(x * 100);

  let verdict = "release";
  let why = "中文主体或证据不足";
  if (info.cleanLength >= 64) {
    if (info.han >= FULL_HAN_GUARD) {
      // 护栏在第一条：汉字够多就是中文思考，不许任何占比判据翻盘。
      why = `汉字 ${info.han} 个（≥${FULL_HAN_GUARD}），判为中文思考`;
    } else if (info.han === 0 && info.latinLetters >= 24) {
      verdict = "latin";
      why = `零汉字、英文字母 ${info.latinLetters} 个，判为纯英文思考`;
    } else if (scan.share >= 0.5 && lineShare >= 0.7 && info.latinLetters >= minLatin) {
      // 双判据：字符占比 + 行占比。只看字符占比会被"少数超长英文行"拖翻（v0.8.1 误杀 114 条），
      // 只看行占比则对"一句话里塞整段英文"的形态不敏感。
      verdict = "latin";
      why = `纯英文长行占正文 ${pct(scan.share)}%（${scan.englishLines}/${scan.lines} 行 = ${pct(lineShare)}%），汉字仅 ${info.han} 个`;
    } else if (
      // v0.10.0 收紧：汉字 ≥100 时不再启用句段判据。
      //
      // 起因（v083.test.mjs:53）：那段文本是「4 行中文思考 + 1 行英文引用」，汉字约 120 个，
      // 完全是中文主体；但英文那行足够长，句段判据把整段判死 —— 误杀面被扩大。
      // 100 这个界不是拍的：FULL_HAN_GUARD=200 管 ≥200 的强中文；100~200 是「中文主体但被
      // 英文引用拉低占比」的灰区，本来就该交回原双判据（字符占比 + 行占比）判，而不是交给
      // 为「中文套话 + 纯英文正文」设计的句段判据。样本外推：747 块真实中文技术思考里
      // han≥100 的占绝大多数（v0.9.0 标定：误杀 3 条都是 han<100 的短块）。
      info.han < 100 &&
      (() => {
        // v0.9.0 修法 E：句级英文段占比。真实中文技术思考实测 747 块零命中（enChars>=100 的块 0 个），
        // 而「中文套话 + 无中文标点的英文大段」形态实测 81%~91%，分离度足够。
        const er = englishRunScan(raw, stripNoise);
        return er.enChars >= 150 && er.ratio >= 0.4;
      })()
    ) {
      const er = englishRunScan(raw, stripNoise);
      verdict = "latin";
      why = `连续英文句子段 ${er.enChars} 字符占正文 ${pct(er.ratio)}%（阈值 ≥150 字符 且 ≥40%，且纯英文行占 ${pct(lineShare)}% > 50%），汉字仅 ${info.han} 个，判为英文主导`;
    } else if (info.han > 0) {
      why = `汉字 ${info.han} 个占正文 ${pct(hanRatio)}%，纯英文长行仅 ${pct(lineShare)}%（${scan.englishLines}/${scan.lines} 行），英文句段不足`;
    }
  }

  return {
    verdict,
    why,
    han: info.han,
    hanRatio,
    latinLetters: info.latinLetters,
    englishShare: scan.share,
    englishLineShare: lineShare,
    englishLines: scan.englishLines,
    lines: scan.lines,
    cleanLength: info.cleanLength,
  };
}

/**
 * v0.8.0 全文终审：整段思考是否"英文主导"。v0.8.1 起改用行级判据，避免技术性中文思考被误杀。
 * 判据（保守，宁放行不误杀）：
 *   ① 正文（跳过围栏代码块）里 ≥50% 的字符落在"零汉字且英文词 ≥6"的行上 → latin；
 *   ② 兜底（模型把英文写成一整段无换行时）：汉字 < 120 且汉字占比 < cjkRatio 且英文字母 ≥ fullMinLatin → latin；
 *   其余一律 release。
 */
export function fullVerdict(text, opts = {}) {
  return fullStats(text, opts).verdict;
}

/**
 * v0.9.0 修法 E：句级英文段抽取。
 * v0.8.1 的行级判据（englishLineScan）只能回答「这一行/这一句是不是纯英文」，
 * 对「一句中文套话 + 后接一大段无中文标点的英文」完全不敏感 —— 那整段因为含几个汉字
 * 被算成中文段（实测：test/v080.test.mjs 的 186/226 两条用例正是这个形态，原版 v0.8.6 挂）。
 * 这里改抽「连续英文句子段」：以大写字母起头、≥40 字符、以英文句末标点收尾的连续段，
 * 再算它占干净正文的比例。真实中文技术思考里英文都是短标识符/路径，抽不出长段
 * （747 块真实 reasoning 实测：enChars>=100 的块 0 个），而套话掩护形态能到 81~91%。
 * @param {string} raw
 * @param {(s: string) => string} strip 剥噪函数
 * @returns {{enChars: number, cleanLength: number, ratio: number}}
 */
function englishRunScan(raw, strip) {
  const clean = strip(raw);
  const runs = String(raw ?? "").match(/(?:[A-Z][A-Za-z'\u2019\-,;:()" ]{40,}[.!?])(?:\s+[A-Za-z][A-Za-z'\u2019\-,;:()" ]{20,}[.!?])*/g) ?? [];
  let enChars = 0;
  for (const m of runs) enChars += strip(m).length;
  return { enChars, cleanLength: clean.length, ratio: clean.length > 0 ? enChars / clean.length : 0 };
}

/** 行级英文占比：逐行剥噪（跳过围栏代码块、跳过 <16 干净字符的短行），数"纯英文正文行"。 */
function englishLineScan(raw) {
  let inFence = false;
  let englishChars = 0;
  let contentChars = 0;
  let englishLines = 0;
  let lines = 0;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (/^\x60\x60\x60/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;
    // v0.8.1：按中文句末标点再切一刀——模型常在"一句中文"后面紧跟"一整段英文"而不换行，
    // 若只按行看，整行因含汉字被算成中文段，漏掉后半段英文。句级切分后英文片段独立参与统计。
    for (const piece of trimmed.split(/[。！？；]/)) {
      const clean = stripNoise(piece);
      if (clean.length < 16) continue;
      lines += 1;
      contentChars += clean.length;
      const hanMatches = clean.match(HAN_ALL);
      const han = hanMatches ? hanMatches.length : 0;
      const words = (clean.match(/[A-Za-z]{2,}/g) ?? []).length;
      if (han === 0 && words >= 6) {
        englishChars += clean.length;
        englishLines += 1;
      }
    }
  }
  return {
    share: contentChars > 0 ? englishChars / contentChars : 0,
    englishLines,
    lines,
    englishChars,
    contentChars,
  };
}
export function retryHint(sample, stage = "head") {
  const isFull = stage === "full";
  const head = typeof sample === "string" && sample.trim()
    ? isFull
      ? `你刚才的思考以「${sample.trim().slice(0, 40)}」开头，但中途大段转成了英文，已被整段丢弃并重新采样。`
      : `你刚才的思考以「${sample.trim().slice(0, 40)}」这样的英文开头，已被整段丢弃并重新采样。`
    : "刚才的思考过程因语言不符合要求，已被整段丢弃并重新采样。";
  const lines = [
    head,
    "这一次的思考必须从头到尾都用简体中文书写：",
    "第一句就写成「我需要先分析…」「让我逐步推导…」这样以中文开头，全程不要出现英文句子或英文草稿。",
  ];
  if (isFull) {
    lines.push("特别注意：上一条就是开头用了几个中文字、正文却全程英文 —— 这次从第一个字符到最后一个字符都必须是简体中文叙述，不允许只开头摆几个中文字然后切换成英文。");
  }
  lines.push("代码、命令、API 名、文件名和专有名词保留原文，不要翻译。");
  return lines.join("");
}

/** 无样本时的固定重采样指令（向后兼容导出）。 */
export const RETRY_HINT = retryHint("");
