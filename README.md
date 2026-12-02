# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

A VS Code extension to inspect changes on the current Git branch against a base branch or commit.

![Better Git Diff Preview](resources/preview.png)

## Features

- **Switch comparison scope from one menu**:
  - **Branch** (default): Compare against a base branch (auto-detects `upstream/master`, `origin/main`, etc. via `merge-base`, or switch to `direct` diff). You can also pick any commit on the current branch as the baseline.
  - **Uncommitted**: Working tree vs `HEAD` (staged + unstaged + untracked).
  - **Unstaged**: Working tree vs index.
  - **Staged**: Index vs `HEAD`.
  - **Committed**: Inspect a single commit (`C~1..C`).
- **Tree and list views**: Compact folder tree by default, switchable to a flat list, with filename filtering and sorting (Path, Changes, Status).
- **Native VS Code diffs**: Click a file to open the built-in side-by-side diff editor, or open all changed files in the multi-file diff editor.
- **Inline review comments**: Add comments in the diff editor gutter and copy them as Markdown grouped by file and line number.
- **Worktree switcher**: Appears automatically when the repository has multiple Git worktrees.

## License & Attribution

MIT License. Based on [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) by Maik Riechert.

Source code: [jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
