# 发布清单

这个文件夹就是**干净的仓库根目录**。按顺序做完就能推上 GitHub。

---

## 0. 先替换占位符

全文搜索 `xiaobu573040026`（出现在 `package.json`、`README.md`、`LICENSE`、`docs/DETAIL.md`、`docs/PUBLISH.md`），换成你的 GitHub 用户名。

```powershell
cd <这个目录>
(Get-ChildItem -Recurse -File -Include *.md,*.json,*.yml,LICENSE | Select-String -Pattern 'xiaobu573040026').Count
# 替换（把 YOUR_NAME 换成你的用户名）：
(Get-ChildItem -Recurse -File -Include *.md,*.json,LICENSE | ForEach-Object {
  $t = Get-Content $_.FullName -Raw -Encoding UTF8
  if ($t -match 'xiaobu573040026') { Set-Content $_.FullName ($t.Replace('xiaobu573040026','YOUR_NAME')) -Encoding UTF8 -NoNewline }
})
```

顺手把 `package.json` 里的 `author` 填上（可写成 `"author": "你的名字 <you@example.com>"`）。

## 1. 本地自检

```powershell
npm test        # 145 个测试必须全绿（v0.8.4）
npm run check   # 六个入口文件语法
```

## 2. 建本地仓库并提交

```powershell
git init -b main
git add -A
git -c user.name="你的名字" -c user.email="you@example.com" commit -m "feat: dsh-zh-thinking 0.3.0 — 强制中文思考 + 自动展开 + 中文思考面板"
```

> 如果你已经配过 `git config --global user.name/user.email`，上面 `-c` 两个参数可以去掉。
> 提交历史里想用 GitHub 头像邮箱，就去 GitHub → Settings → Emails 拿 `xxxx@users.noreply.github.com`。

## 3. 在 GitHub 建仓库

- 名字：`dsh-zh-thinking`
- 可见性：Public
- **不要**勾选 Add README / .gitignore / license（本地已经有）

然后：

```powershell
git remote add origin https://github.com/xiaobu573040026/dsh-zh-thinking.git
git push -u origin main
```

## 4. 仓库 About（简介，直接粘）

> Force DeepSeek to reason in Chinese: samples the first reasoning characters at the llm/stream waterfall and discards + re-samples any attempt that opens in English. Ships auto-expand reasoning and a thinking-language dashboard. DSH plugin.

中文版（想要中文简介就用这个）：

> 让 DeepSeek 在 DSH 里**强制用中文思考**：在 `llm/stream` 上拦截英文开头，整段丢弃并带硬指令重采样。附自动展开思考、中文思考面板与成本熔断。

## 5. Topics（最多 20 个，按需挑）

```
deepseek  deepseek-runtime  dsh  dsh-plugin  cordis  reasoning  chain-of-thought
cot  thinking  chinese  language-enforcement  llm  ai  plugin  typescript
```

## 6. 首次 Release

- Tag：`v0.3.0`，Target：`main`
- 标题：`v0.3.0 — 强制中文思考能用了`
- 说明（直接粘）：

```markdown
首个可用版本。

## 功能
- **强制中文思考**：`llm/stream` waterfall 上扣住 reasoning 开头，判英文则整段丢弃 + 带硬指令重采样，只透传中文思考
- **自动展开思考**：MutationObserver 扫描折叠头（前缀锚定，不误伤会话标题），`all` / `live` 两档
- **中文思考面板**：拦截数、首句中文率、最终中文率、英文开场 Top 榜、24 小时分布、三个开关
- **成本熔断**：连续 3 次判死进 10 分钟冷却，不再丢弃重采样

## 实测
DSH 0.2.2-rc.5 · `cn:deepseek-v4.1-flash` · `reasoningEffort: max`
`calls 180 / ok 107 / ok-after-retry 1 / gave-up 0`，首句中文率 87.0%，一次没吞回答。

## 安装
```powershell
dsh plugin --profile desktop add github:xiaobu573040026/dsh-zh-thinking
```
```

## 7. 可选：发 npm

想让人 `npm i dsh-zh-thinking` 就能装，需要：

1. `package.json` 里 `files` 已包含 `lib/ bin/ cordis.patch.yml README.md LICENSE`（已配好）；
2. `npm login` 后 `npm publish --access public`；
3. 之后安装命令变 `dsh plugin --profile desktop add dsh-zh-thinking`。

注意：npm 包名 `dsh-zh-thinking` 若被占用，改成 `@你的scope/dsh-zh-thinking`，同时更新 README 里的安装命令。

## 8. 发布后自检

- [ ] 仓库首页 README 正常渲染（表格、代码块、流程图）
- [ ] About 有简介 + topics
- [ ] `v0.3.0` tag 存在，Release 页面能看到说明
- [ ] 从**另一台机器/干净 profile** 用 README 的命令装一遍，装完重启能看到「中文思考」面板
- [ ] 把 `docs/xiaohongshu.md` 里的仓库名占位换成真实仓库名再发笔记
