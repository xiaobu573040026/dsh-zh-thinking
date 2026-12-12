#!/usr/bin/env node
/**
 * dsh-zh-thinking 自检（doctor）：回答一个问题 —— **本插件的东西到底有没有进到模型请求里？**
 *
 * 为什么需要它：v0.10.0 之前我们只能看自己的 events.jsonl 说「注册成功」。
 * 但注册成功 ≠ 进了请求：preset 装配可能重写 sections（YKennen 类）、
 * 宿主可能有 suppressRuntimeContext()、order 也可能被别人挤到前面。
 * 生态里 44 家只有 1 家（dsh-zh-yayan tools/firststep-gate.mjs）做这件事。
 *
 * 做法：解码会话日志（session.v4.jsonl.zstd，多帧 zstd），在真实请求的 system 文本里
 * 搜本插件的特征串 —— 不是搜我们自己的日志。
 *
 * 用法：
 *   node bin/doctor.mjs                    # 自动取最近一个工作区里最新的会话
 *   node bin/doctor.mjs --session <zstd>   # 指定会话文件
 *   node bin/doctor.mjs --all              # 扫最近 5 个会话，报告每一个
 *   node bin/doctor.mjs --json             # 机器可读输出
 *
 * 退出码：0 = 注入到达且是新版文本；1 = 未到达 / 是旧版文本；2 = 无法判定（没有会话）。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);

/** 多帧 zstd：DSH 的 session.v4.jsonl.zstd 是「每条记录一帧」追加写的。 */
export function decodeMultiFrame(buf) {
  const offs = [];
  let i = 0;
  for (;;) {
    const k = buf.indexOf(MAGIC, i);
    if (k < 0) break;
    offs.push(k);
    i = k + 4;
  }
  const parts = [];
  let bad = 0;
  let merged = 0;
  for (let n = 0; n < offs.length; n += 1) {
    // 帧内碰撞容错：压缩后的数据里可能**恰好**出现 magic 四字节（概率 1/2^32 每位，但文件够大就会遇到）。
    // 那一刀会把一帧切成两半，前半解压失败。所以失败时把边界往后延到下一个 magic 再试，
    // 直到解出来为止 —— 这样碰撞只浪费一点 CPU，不丢数据。
    let ok = false;
    for (let m = n; m < offs.length; m += 1) {
      const end = m + 1 < offs.length ? offs[m + 1] : buf.length;
      try {
        parts.push(zstdDecompressSync(buf.subarray(offs[n], end)));
        if (m > n) merged += 1;
        n = m;
        ok = true;
        break;
      } catch {
        /* 边界不对，继续合并下一段 */
      }
    }
    if (!ok) bad += 1;
  }
  return { text: Buffer.concat(parts).toString("utf8"), frames: offs.length, bad, merged };
}

/** 本插件提示词段的特征串。新版（v0.10.0）多两句 few-shot；旧版只有黑名单那句。 */
export const MARKERS = {
  sectionName: "zh-thinking:language",
  fewshot: "正确的开头长这样", // v0.10.0 新增
  blacklist: "Let me / I need / The user",
  tail: "dsh-zh-thinking 会抽样校验", // v0.1.0 起就有
};

function argOf(name) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return null;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}
const asJson = process.argv.includes("--json");
const scanAll = process.argv.includes("--all");
const explicit = argOf("session");

/** 最近 N 个会话文件（按 mtime 倒序）。 */
function recentSessions(limit) {
  const home = process.env.USERPROFILE || os.homedir();
  const root = path.join(home, ".dsh", "sessions");
  if (!fs.existsSync(root)) return [];
  const out = [];
  for (const ws of fs.readdirSync(root)) {
    const wsDir = path.join(root, ws);
    let ents = [];
    try {
      ents = fs.readdirSync(wsDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const z = path.join(wsDir, e.name, "session.v4.jsonl.zstd");
      if (!fs.existsSync(z)) continue;
      try {
        const st = fs.statSync(z);
        out.push({ file: z, mtime: st.mtimeMs, size: st.size, id: e.name });
      } catch {
        /* 读不到就跳过 */
      }
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, limit);
}

export function inspect(file) {
  const buf = fs.readFileSync(file);
  const { text, frames, bad, merged } = decodeMultiFrame(buf);
  const count = (needle) => {
    let n = 0;
    let i = 0;
    for (;;) {
      const k = text.indexOf(needle, i);
      if (k < 0) break;
      n += 1;
      i = k + needle.length;
    }
    return n;
  };
  const c = {
    frames,
    bad,
    merged,
    chars: text.length,
    sectionName: count(MARKERS.sectionName),
    fewshot: count(MARKERS.fewshot),
    blacklist: count(MARKERS.blacklist),
    tail: count(MARKERS.tail),
  };
  c.reached = c.tail > 0;
  c.isNewText = c.fewshot > 0;
  c.verdict = !c.reached ? "未到达" : c.isNewText ? "已到达（v0.10.0 新文本）" : "已到达（旧文本，v0.9.x 及以前）";
  return c;
}

/** 读当前磁盘上的 package.json 版本（与「进程实际加载的版本」可能不同）。 */
export function fileVersion(pkgRoot) {
  try {
    const p = path.join(pkgRoot, "package.json");
    return JSON.parse(fs.readFileSync(p, "utf8")).version ?? "";
  } catch {
    return "";
  }
}

/** 顺带读最新 apply 事件，确认装的是哪个版本、闸门参数是什么。 */
function latestApply() {
  const home = process.env.USERPROFILE || os.homedir();
  const cands = [
    path.join(home, ".dsh", "profiles", "desktop", "node_modules", "dsh-zh-thinking", ".state", "events.jsonl"),
  ];
  for (const f of cands) {
    if (!fs.existsSync(f)) continue;
    const txt = fs.readFileSync(f, "utf8");
    const lines = txt.trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const l = lines[i];
      if (!l.includes('"kind":"apply"')) continue;
      try {
        const j = JSON.parse(l);
        return { file: f, t: j.t, version: j.version, cfg: j.cfg };
      } catch {
        continue;
      }
    }
  }
  return null;
}

const targets = explicit && explicit !== true
  ? [{ file: String(explicit), id: path.basename(path.dirname(String(explicit))), mtime: 0, size: 0 }]
  : recentSessions(scanAll ? 5 : 1);

const applyInfo = latestApply();
const pkgRoot = applyInfo?.cfg?.stateDir ? path.dirname(applyInfo.cfg.stateDir) : "";
const diskVersion = pkgRoot ? fileVersion(pkgRoot) : "";
const report = {
  doctor: "dsh-zh-thinking",
  checkedAt: new Date().toISOString(),
  apply: applyInfo,
  diskVersion,
  // 磁盘版本与进程加载版本不一致 ⇒ 改了代码没重启（ESM 已缓存），这是最常见的"改了没生效"。
  versionMatch: Boolean(diskVersion && applyInfo?.version && diskVersion === applyInfo.version),
  sessions: [],
};
for (const t of targets) {
  try {
    report.sessions.push({ id: t.id, file: t.file, ...inspect(t.file) });
  } catch (e) {
    report.sessions.push({ id: t.id, file: t.file, error: String(e.message) });
  }
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("dsh-zh-thinking doctor");
  const a = report.apply;
  if (a) {
    console.log("  进程加载的  : v" + a.version + "（apply @ " + a.t + "）");
    if (report.diskVersion) {
      console.log("  磁盘上的    : v" + report.diskVersion +
        (report.versionMatch ? "（一致）" : "  ⚠️ 与进程不一致 —— 改了代码没重启，ESM 已缓存"));
    }
    if (a.cfg) {
      console.log("  闸门参数    : probeChars=" + a.cfg.probeChars + " minHan=" + a.cfg.minHan +
        " cjkRatio=" + a.cfg.cjkRatio + " fullScan=" + a.cfg.fullScan + " dryRun=" + a.cfg.dryRun +
        " gate=" + a.cfg.gate);
    }
  } else {
    console.log("  装的是      : （没找到 apply 事件，插件可能没加载）");
  }
  if (!report.sessions.length) {
    console.log("  会话        : 没找到 session.v4.jsonl.zstd");
    console.log("");
    console.log("判定：无法判定（没有会话日志）。先跑一轮对话再来。");
    process.exit(2);
  }
  for (const s of report.sessions) {
    console.log("");
    console.log("  会话        : " + s.id);
    if (s.error) {
      console.log("    读取失败  : " + s.error);
      continue;
    }
    console.log("    帧/字符   : " + s.frames + " 帧（坏 " + s.bad + "，帧内碰撞合并 " + (s.merged || 0) + "） / " + s.chars + " 字符");
    // 主判据：段文本里的特征串。它们只可能来自 PROMPT_SECTION，不会来自对话内容。
    console.log("    ✅ 尾部特征 : " + s.tail + " 次（\"dsh-zh-thinking 会抽样校验\" —— 只可能来自本插件的段）");
    console.log("    ✅ few-shot : " + s.fewshot + " 次（v0.10.0 新增，用来区分新旧文本）");
    console.log("    黑名单     : " + s.blacklist + " 次");
    // 段名只作参考：它可能来自对话/代码内容（例如有人贴过这个名字），命中 0 次**不代表**没到达。
    console.log("    ⚠️ 段名参考 : " + s.sectionName + " 次（" + MARKERS.sectionName + "）—— 可能被对话内容污染，不作为判据");
    console.log("    判定      : " + s.verdict);
  }
  // 结论只针对**最新一个会话**：--all 会扫到历史会话，拿它们下结论会误报
  // （例如某个 v0.9.x 时代的会话当然没有 v0.10.0 的 few-shot）。
  const latest = report.sessions[0];
  const bad = latest && !latest.reached ? [latest] : [];
  const old = latest && latest.reached && !latest.isNewText ? [latest] : [];
  console.log("");
  if (bad.length) {
    console.log("结论：有会话里**没找到本插件的提示词段** —— 注入没到达请求。");
    console.log("下一步：1) 确认 prompt=true；2) 看是否有 preset 重写 sections；3) 看宿主是否调了 suppressRuntimeContext()。");
    process.exit(1);
  }
  if (report.sessions.length > 1) {
    const hist = report.sessions.slice(1);
    const oldHist = hist.filter((s) => s.reached && !s.isNewText).length;
    console.log("说明：以上除第一条外是历史会话（仅供参考）。其中 " + oldHist + " 个是旧版文本 —— 那是它们当时的版本，不是当前问题。");
    console.log("");
  }
  if (old.length) {
    console.log("结论：注入到达，但用的是**旧版文本** —— 改了提示词却没生效（需重启宿主，ESM 已缓存）。");
    process.exit(1);
  }
  console.log("结论：注入到达，且用的是 v0.10.0 新文本。");
  console.log("注意：doctor 只能证明「文本进了请求」，不能证明「模型照做了」——后者只能看 events.jsonl 的 retry 率。");
}

const failed = report.sessions.some((s) => !s.reached || !s.isNewText);
if (asJson) process.exit(failed ? 1 : 0);
