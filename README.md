# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

A VS Code extension to inspect changes on the current Git branch against a base branch or commit.

## Features

- **Switch comparison scope from one menu**:
  - **Branch** (default): Compare against a base branch (auto-detects `upstream/master`, `origin/main`, etc. via `merge-base`, configurable to `direct` in settings).
  - **Committed**: Click a commit to inspect it, or `Shift+click` another commit to view the cumulative diff across a commit range.
  - **Uncommitted**: Working tree vs `HEAD` (staged + unstaged + untracked).
  - **Unstaged**: Working tree vs index.
  - **Staged**: Index vs `HEAD`.
- **Tree and list views**: Compact folder tree by default with Git status badges (`A` / `M` / `D` / `R` / `U`), switchable to a flat list, with filename filtering and sorting (Path, Changes, Status).
- **Native VS Code diffs**: Click a file to open the built-in side-by-side diff editor, or open all changed files in the multi-file diff editor.
- **Inline review comments**: Add comments in the diff editor gutter and copy them as numbered Markdown items with code snippets.
- **Worktree switcher**: Appears automatically when the repository has multiple Git worktrees.

## Settings

- `betterGitDiff.branchDiffMode`: `mergeBase` (default) or `direct`.
- `betterGitDiff.language`: `auto` (default), `en`, or `zh`.

## License & Attribution

MIT License. Based on [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) by Maik Riechert.

Source code: [jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
