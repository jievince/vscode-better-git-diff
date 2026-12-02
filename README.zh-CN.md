# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

一个用于在 VS Code 侧边栏查看当前 Git 分支改动的插件，方便在分支基线、单次提交和工作区改动之间快速切换。

```text
┌────────────────────────────────────┐
│ [ 分支 ▾ ]    +142 -31    ▤ 🔍 ≡ ↻ │
│ [ feat/login ▾ ] → [ origin/main ▾ ]│
├────────────────────────────────────┤
│ ▾ src                            5 │
│   ▾ auth                         3 │
│     session.ts           +54 -12 M │
│     token.ts                 +36 A │
│     types.ts              +14 -3 M │
│   ▾ api                          2 │
│     client.ts            +21 -10 M │
│ ▾ tests                          1 │
│   session.test.ts          +9 -4 M │
└────────────────────────────────────┘
```

## 功能

- **5 种对比范围一键切换**：
  - **分支**（默认）：自动识别 `upstream/master`、`origin/main` 等主干分叉点（`merge-base`，可在设置中改为 `direct` 直接对比）。
  - **已提交**：统一的 Commit 搜索列表，支持顶部一键切换 **仅此提交**（`C~1..C`）或 **从此至今**（`C..当前工作区`）。
  - **未提交**：工作区相对 `HEAD` 的全部改动（含暂存、未暂存与未跟踪文件）。
  - **未暂存**：工作区相对暂存区的改动。
  - **已暂存**：暂存区相对 `HEAD` 的改动。
- **目录树与平铺列表**：默认以紧凑目录树 + VS Code 原生 Seti 文件图标展示，支持切换平铺列表、按文件名过滤以及按路径 / 改动量 / 状态排序。
- **原生 Diff 体验**：点击文件直接打开 VS Code 原生左右 Diff 编辑器，支持一键打开多文件 Diff（PR 视图）。
- **行内 Review 批注**：在 Diff 编辑器行号左侧添加批注，一键复制为带序号和代码片段的 Markdown。
- **Worktree 切换**：仓库存在多个 Git Worktree 时自动显示切换入口。

## 设置项

- `betterGitDiff.branchDiffMode`：`mergeBase`（默认）或 `direct`。
- `betterGitDiff.language`：`auto`（默认跟随 VS Code）、`en` 或 `zh`。

## 开源协议与致谢

MIT License。基于 Maik Riechert 的 [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) 二次开发。

源码仓库：[jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
