#!/usr/bin/env node
/**
 * 统计 dsh-zh-thinking 的闸门事件（复用 lib/stats.js，避免两套统计逻辑漂移）。
 *
 * 用法：
 *   node bin/report.mjs                     # 读默认状态目录
 *   node bin/report.mjs --dir <path>        # 指定状态目录
 *   node bin/report.mjs --last 20           # 附带最近 20 条原始事件
 *   node bin/report.mjs --hours             # 附 24 小时分布（只显示有数据的时段）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseEvents, summarize } from "../lib/stats.js";

const pkgRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const argv = process.argv.slice(2);
const argOf = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const dir = path.resolve(argOf("--dir", path.join(pkgRoot, ".state")));
const file = path.join(dir, "events.jsonl");
const last = Number(argOf("--last", "0")) || 0;
const showHours = argv.includes("--hours");

if (!fs.existsSync(file)) {
  console.log(`还没有事件文件：${file}`);
  console.log("说明：插件尚未被宿主加载（需要重启 DSH），或者 log 被关掉了。");
  process.exit(0);
}

const events = parseEvents(fs.readFileSync(file, "utf8"));
const stats = summarize(events);
const pct = (value) => (value === null || value === undefined ? "—" : `${(value * 100).toFixed(1)}%`);

console.log(`事件文件：${file}`);
console.log(`总事件 ${stats.totalEvents}${stats.lastSeen ? `，最后一条 ${new Date(stats.lastSeen).toLocaleString()}` : ""}`);
if (stats.versions.length) console.log(`插件版本：${stats.versions.join(", ")}`);
console.log("");
console.log("按类型：");
for (const [kind, n] of Object.entries(stats.byKind).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${kind.padEnd(16)} ${n}`);
}
console.log("");
console.log(`调用次数（CALL_KINDS）      ${stats.calls}`);
console.log(`  其中有 reasoning          ${stats.withReasoning}`);
console.log(`  首句即中文               ${stats.firstOk}`);
console.log(`  重采样后中文             ${stats.okAfterRetry}`);
console.log(`  重采样后仍英文(放行)      ${stats.gaveUp}`);
console.log(`  重采样次数（事件）        ${stats.retries}`);
console.log(`  首句中文率               ${pct(stats.firstSentenceChineseRate)}`);
console.log(`  最终中文率               ${pct(stats.finalChineseRate)}`);
console.log(`被丢弃的英文思考字符：      ${stats.discardedChars}`);
// v0.7.0 / v0.8.0 新增口径：空思考块、终审拦截、重采样成功率、丢弃 token 估算
console.log(`  空思考块                 ${stats.emptyReasoning}`);
console.log(`  重采样成功率             ${pct(stats.retrySuccessRate)}`);
console.log(`  终审拦截（full）         ${stats.fullRetries}`);
console.log(`  丢弃字符估算 token       ${stats.discardedTokensEst}`);

if (stats.topOpeners.length) {
  console.log("");
  console.log("被丢弃的英文开场 Top：");
  for (const item of stats.topOpeners) console.log(`  “${item.opener} …” ×${item.count}`);
}

// v0.8.4：按模型分布（选模型时最有用 —— 哪个模型爱用英文思考一眼可见）
if (stats.byModel.length) {
  console.log("");
  console.log("按模型（调用 / 中文 / 空思考 / 重采样 / 终审 / 重采样成功率 / 空思考率）：");
  for (const m of stats.byModel) {
    console.log(
      `  ${String(m.key).padEnd(38)} ${String(m.calls).padStart(6)}  ${String(m.cjk).padStart(5)}  ${String(m.empty).padStart(5)}  ` +
        `${String(m.retries).padStart(4)}  ${String(m.fullRetries).padStart(4)}  ${pct(m.retryRate).padStart(7)}  ${pct(m.emptyRate).padStart(7)}`,
    );
  }
}

// v0.8.4：近 7 天趋势
if (stats.daily.length) {
  console.log("");
  console.log("近 7 天：");
  for (const d of stats.daily) {
    console.log(`  ${d.date}  调用 ${String(d.calls).padStart(5)}  中文 ${String(d.cjk).padStart(5)}  英文 ${String(d.latin).padStart(4)}  空思考 ${String(d.empty).padStart(4)}  中文率 ${pct(d.rate)}`);
  }
}

if (showHours) {
  const active = stats.hourly.filter((bucket) => bucket.calls > 0);
  if (active.length) {
    console.log("");
    console.log("按小时（本地时区）：");
    for (const bucket of active) {
      console.log(
        `  ${String(bucket.hour).padStart(2, "0")}:00  调用 ${bucket.calls}  中文 ${bucket.cjk}  英文 ${bucket.latin}  丢弃 ${bucket.discarded}`,
      );
    }
  }
}

if (last > 0) {
  console.log("");
  console.log(`最近 ${Math.min(last, events.length)} 条：`);
  for (const row of events.slice(-last)) {
    const when = row.t ?? (row.at ? new Date(row.at).toISOString() : "");
    const bits = [when, row.kind, row.model, row.purpose].filter(Boolean).join("  ");
    console.log(`  ${bits}${row.firstSample ? `\n      ${String(row.firstSample).slice(0, 120).replace(/\n/g, " ")}` : ""}`);
  }
}
