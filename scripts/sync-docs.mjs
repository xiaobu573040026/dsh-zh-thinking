#!/usr/bin/env node
/**
 * 把「版本号 / 测试数」这类会腐坏的数字同步到所有对外文档。
 *
 * 背景：v0.7.3 到 v0.8.5 期间，README 顶部 badge、docs/DETAIL.md、docs/xiaohongshu.md
 * 各有一处版本号或测试数停在旧值，是人工发版时最容易漏的地方（漏了就是"介绍页在说谎"）。
 * 所以把它变成发布流水线的一步：release.mjs 在 bump 之后调本脚本。
 *
 * 用法：
 *   node scripts/sync-docs.mjs <version> [testCount]
 *   node scripts/sync-docs.mjs 0.8.6 145
 *
 * 找不到目标就跳过并打印提示（不抛错，避免阻塞发布）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const version = process.argv[2];
const testCount = process.argv[3] && /^\d+$/.test(process.argv[3]) ? process.argv[3] : null;

if (!version || !/^\d+\.\d+\.\d+/.test(version)) {
  console.log("sync-docs: 缺少合法版本号，跳过");
  process.exit(0);
}

const changes = [];

function patch(rel, rules) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) {
    console.log(`sync-docs: ${rel} 不存在，跳过`);
    return;
  }
  const before = fs.readFileSync(abs, "utf8");
  let after = before;
  for (const [re, repl, label] of rules) {
    after = after.replace(re, (...args) => {
      const next = typeof repl === "function" ? repl(...args) : repl;
      // String.replace 的回调返回值不会被展开，所以字符串模板里的 $1/$2 会原样写进文件。
      // 这个坑在 v0.8.5 真的把 docs/DETAIL.md 写成了 "$1145$2"，加断言防止再来一次。
      if (/\$\d/.test(String(next))) {
        throw new Error(`sync-docs: ${rel} 的替换模板 ${String(next)} 里含未展开的 $N，请改用函数形式`);
      }
      if (next !== args[0]) changes.push(`${rel}: ${label} → ${next}`);
      return next;
    });
  }
  if (after !== before) {
    fs.writeFileSync(abs, after, "utf8");
  }
}

// README：两枚 badge
patch("README.md", [
  [/badge\/version-[\d.]+-/g, `badge/version-${version}-`, "版本 badge"],
  ...(testCount ? [[/tests-\d+%20passing/g, `tests-${testCount}%20passing`, "测试 badge"]] : []),
]);

// docs/DETAIL.md：命令行示例里的测试数量说明
if (testCount) {
  // 注意：String.replace 的回调返回值不会被展开 $1/$2，所以这里必须用函数
  patch("docs/DETAIL.md", [
    [/(npm test\s+#\s*)\d+(\s*个测试)/g, (m, p1, p2) => `${p1}${testCount}${p2}`, "测试数量说明"],
  ]);
}

// docs/xiaohongshu.md：自查清单里的"版本号写当前实测版本"
patch("docs/xiaohongshu.md", [
  [/v\d+\.\d+\.\d+，\d+ 个测试/g, `v${version}，${testCount ?? "145"} 个测试`, "自查清单版本"],
  [/版本号写当前实测版本（v[\d.]+）/g, `版本号写当前实测版本（v${version}`, "自查清单表述"],
]);

if (changes.length) {
  console.log(`sync-docs: 已同步 ${changes.length} 处`);
  for (const c of changes) console.log(`  · ${c}`);
} else {
  console.log(`sync-docs: 文档已是 v${version}${testCount ? ` / ${testCount} 测试` : ""}，无需改动`);
}
