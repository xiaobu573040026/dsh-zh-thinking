// v0.8.3 文档更新（README + DETAIL）
import fs from "node:fs";

let n = 0;
function sub(file, re, b, why) {
  let s = fs.readFileSync(file, "utf8");
  if (!re.test(s)) {
    console.error(`MISS ${why}`);
    process.exitCode = 1;
    return;
  }
  s = s.replace(re, b);
  fs.writeFileSync(file, s);
  n += 1;
  console.log(`OK ${why}`);
}

sub(
  "README.md",
  /- \*\*工具\*\* \| \*\*判定测试\*\*（粘一段文本看 verdict \+ 理由，零模型调用）/,
  "- **工具** | **判定测试**（粘一段文本同时看「开头判定」与「全文终审」两个结论 + 理由，零模型调用，v0.8.3）",
  "README 210 行 工具标签",
);

sub(
  "README.md",
  /\| POST \| `\/zh-thinking\/api\/judge` \| `\{text\}` → verdict \+ 解释 \+ 计数（v0\.5\.0 新增，零模型调用） \|/,
  "| POST | `/zh-thinking/api/judge` | `{text}` → 开头判定 verdict + 解释 + 计数，另带 `final`（全文终审对象，v0.8.3）；零模型调用 |",
  "README 293 行 API 表",
);

sub(
  "README.md",
  /│   ├── v081\.test\.mjs/,
  "│   ├── v083.test.mjs   # v0.8.2 终审判据定稿（见下）\n│   ├── v084.test.mjs   # v0.8.3：/judge 带 final 终审对象 / 开头与终审可不同\n│   ├── v081.test.mjs",
  "README 测试列表插入 v084",
);

// 上一行插入会与既有 v083 行重复，删掉重复的那条
{
  let s = fs.readFileSync("README.md", "utf8");
  const dup = "│   ├── v083.test.mjs   # v0.8.2 终审判据定稿（见下）\n";
  const keep = "│   └── v083.test.mjs   # v0.8.2：终审判据定稿 —— 汉字护栏与边界 / 双判据两个方向 / 短样本取舍 / 诊断字段\n";
  if (s.includes(dup) && s.includes(keep)) {
    s = s.replace(dup, "");
    fs.writeFileSync("README.md", s);
    console.log("OK 去掉重复的 v083 行");
    n += 1;
  } else {
    console.log("SKIP 无重复 v083 行");
  }
}

sub(
  "README.md",
  /- \[x\] 事件导出 \/ 清空 \/ 判定测试工具（v0\.5\.0 已实现 `\/export` `\/clear` `\/judge`）/,
  "- [x] 事件导出 / 清空 / 判定测试工具（v0.5.0 已实现 `/export` `/clear` `/judge`；v0.8.3 判定测试同时显示开头判定与全文终审，判据可自查）",
  "README 446 行 Roadmap",
);

sub(
  "docs/DETAIL.md",
  /\| 判定解释 \| `judge\.explain\(\)` \+ `POST \/judge` \|[^\n]*/,
  "| 判定解释 | `judge.explain()` + `fullStats()` + `POST /judge` | 对任意文本同时给出「开头判定」（verdict + 中文理由 + 动作）与「全文终审」（v0.8.3：verdict + 汉字护栏判定 + 字符/行双占比 + `why`），可在控制台「工具」标签里现场测试判据 |",
  "DETAIL 21 行判定解释",
);

console.log(`\n替换 ${n} 处`);
