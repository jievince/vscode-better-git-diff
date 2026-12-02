# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

参考主流 AI Coding Agent 应用设计的轻量级 VS Code Diff 侧边栏，方便在编辑器内快速 Review AI 生成的改动和本地分支变更。

## 4 种看 Diff 的方式

在顶部下拉菜单中直接切换对比范围：

1. **分支（Branch，默认）** — 查看当前分支相对目标主干分支的全部改动（自动识别 `upstream/master`、`origin/main` 等分叉点 `merge-base`，可在设置中改为 `direct` 直接对比）。
2. **已提交（Committed）** — 点击某个 commit 直接查看单次提交改动；也可以勾选起止两个 commit，一键查看连续 commit 区间的累计改动。
3. **未提交（Uncommitted）** — 查看当前工作区相对 `HEAD` 的全部未提交改动（含已暂存、未暂存与未跟踪文件）。
4. **未暂存 / 已暂存（Unstaged / Staged）** — 分别查看工作区相对暂存区、或暂存区相对 `HEAD` 的改动，并支持快捷暂存、取消暂存与放弃更改。

## 实用特性

- **紧凑目录树与平铺列表**：默认以折叠目录树 + Git 状态徽章（`A` / `M` / `D` / `R` / `U`）+ 每文件 `+N -N` 行数统计展示，支持平铺列表、文件名过滤以及按路径 / 改动量 / 状态排序。
- **原生 Diff 体验**：点击文件打开 VS Code 原生左右 Diff 编辑器，支持一键打开多文件 PR 风格 Diff 视图。
- **面向 AI 的行内 Review 批注**：在 Diff 编辑器行号左侧添加批注，一键复制为带文件路径、行号与代码片段的编号 Markdown，直接粘贴给 AI Agent 修改。
- **多 Worktree 切换**：仓库包含多个 Git Worktree 时，可在右上角工具栏快速切换。

## 设置项

- `betterGitDiff.branchDiffMode`：`mergeBase`（默认）或 `direct`。
- `betterGitDiff.language`：`auto`（默认跟随 VS Code）、`en` 或 `zh`。

## 开源协议与致谢

MIT License。基于 Maik Riechert 的 [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) 二次开发。

源码仓库：[jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
