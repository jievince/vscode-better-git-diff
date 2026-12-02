# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

一个用于在 VS Code 侧边栏查看当前 Git 分支改动的插件，方便在分支基线、单次提交和工作区改动之间快速切换。

![Better Git Diff 预览](resources/preview.png)

## 功能

- **5 种对比范围一键切换**：
  - **分支**（默认）：自动识别 `upstream/master`、`origin/main` 等主干分叉点（`merge-base`），支持切换为直接对比（`direct`），也支持选择当前分支的任意 commit 作为基线。
  - **未提交**：工作区相对 `HEAD` 的全部改动（含暂存、未暂存与未跟踪文件）。
  - **未暂存**：工作区相对暂存区的改动。
  - **已暂存**：暂存区相对 `HEAD` 的改动。
  - **已提交**：查看当前分支中某一个单独 commit 的改动（`C~1..C`）。
- **目录树与平铺列表**：默认以紧凑目录树展示，支持切换平铺列表、按文件名过滤以及按路径 / 改动量 / 状态排序。
- **原生 Diff 体验**：点击文件直接打开 VS Code 原生左右 Diff 编辑器，支持一键打开多文件 Diff（PR 视图）。
- **行内 Review 批注**：在 Diff 编辑器行号左侧添加批注，按文件和行号汇总复制为 Markdown。
- **Worktree 切换**：仓库存在多个 Git Worktree 时自动显示切换入口，支持一键回到当前窗口对应的 Worktree。

## 开源协议与致谢

MIT License。基于 Maik Riechert 的 [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) 二次开发。

源码仓库：[jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
