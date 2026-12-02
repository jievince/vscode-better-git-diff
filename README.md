# Better Git Diff

[English](README.md) | [中文](README.zh-CN.md)

A VS Code extension to inspect changes on the current Git branch against a base branch or commit.

```text
┌────────────────────────────────────┐
│ [ Branch ▾ ]  +142 -31    ▤ 🔍 ≡ ↻ │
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

## Features

- **Switch comparison scope from one menu**:
  - **Branch** (default): Compare against a base branch (auto-detects `upstream/master`, `origin/main`, etc. via `merge-base`, configurable to `direct` in settings).
  - **Committed**: Inspect a single commit (`Single`: `C~1..C`) or all changes since a commit (`Since`: `C..Working Tree`) from one unified commit list.
  - **Uncommitted**: Working tree vs `HEAD` (staged + unstaged + untracked).
  - **Unstaged**: Working tree vs index.
  - **Staged**: Index vs `HEAD`.
- **Tree and list views**: Compact folder tree by default with VS Code Seti file icons, switchable to a flat list, with filename filtering and sorting (Path, Changes, Status).
- **Native VS Code diffs**: Click a file to open the built-in side-by-side diff editor, or open all changed files in the multi-file diff editor.
- **Inline review comments**: Add comments in the diff editor gutter and copy them as numbered Markdown items with code snippets.
- **Worktree switcher**: Appears automatically when the repository has multiple Git worktrees.

## Settings

- `betterGitDiff.branchDiffMode`: `mergeBase` (default) or `direct`.
- `betterGitDiff.language`: `auto` (default), `en`, or `zh`.

## License & Attribution

MIT License. Based on [vscode-git-tree-compare](https://github.com/letmaik/vscode-git-tree-compare) by Maik Riechert.

Source code: [jievince/vscode-better-git-diff](https://github.com/jievince/vscode-better-git-diff)
