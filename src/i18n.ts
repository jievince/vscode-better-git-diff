import { env, workspace } from 'vscode';
import { NAMESPACE } from './constants';

export type Locale = 'zh' | 'en';

export function getLocale(): Locale {
    const setting = workspace.getConfiguration(NAMESPACE).get<string>('language', 'auto');
    if (setting === 'zh') {
        return 'zh';
    }
    if (setting === 'en') {
        return 'en';
    }
    return env.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export interface I18nStrings {
    modes: {
        branch: string;
        uncommitted: string;
        unstaged: string;
        staged: string;
        commit: string;
    };
    loading: string;
    noRepo: string;
    noChanges: string;
    noMatchFilter: string;
    searchBasePlaceholder: string;
    searchCommitPlaceholder: string;
    filterFilesPlaceholder: string;
    sectionBranches: string;
    sectionWorktrees: string;
    backToModes: string;
    noCommits: string;
    useCustomBase: string;
    defaultBadge: string;
    currentBadge: string;
    commitRangeHint: string;
    selectRangeLabel: string;
    commitsRangeLabel: string;
    rangeSelectedLabel: string;
    applyLabel: string;
    cancelLabel: string;
    openAllDiffTip: string;
    viewTreeTip: string;
    viewListTip: string;
    filterTip: string;
    sortPath: string;
    sortChanges: string;
    sortStatus: string;
    sortTip: string;
    refreshTip: string;
    markViewedTip: string;
    openDiffLabel: string;
    openFileTip: string;
    copyAbsPathLabel: string;
    copyPathTip: string;
    stageTip: string;
    unstageTip: string;
    discardTip: string;
    discardConfirm: string;
    discardButton: string;
    worktreeTip: string;
    worktreeWorkspaceBadge: string;
    worktreeHomeTip: string;
    copyReviewForAI: string;
    copiedFeedback: string;
    clearReviewsTip: string;
    reviewPlaceholder: string;
    viewedProgress: string;
}

const ZH: I18nStrings = {
    modes: {
        branch: '分支',
        uncommitted: '未提交',
        unstaged: '未暂存',
        staged: '已暂存',
        commit: '已提交',
    },
    loading: '正在加载...',
    noRepo: '当前工作区未检测到 Git 仓库',
    noChanges: '当前范围没有文件改动',
    noMatchFilter: '没有匹配过滤条件的文件',
    searchBasePlaceholder: '搜索分支，回车可输入任意 ref...',
    searchCommitPlaceholder: '搜索提交...',
    filterFilesPlaceholder: '按文件名或路径过滤...',
    sectionBranches: '分支',
    sectionWorktrees: 'Worktrees',
    backToModes: '已提交',
    noCommits: '暂无提交记录',
    useCustomBase: '使用 "{ref}" 作为基线',
    defaultBadge: '默认',
    currentBadge: '当前',
    commitRangeHint: '勾选起止两个提交以选择区间',
    selectRangeLabel: '选区间',
    commitsRangeLabel: '{n} 个提交 · {from}..{to}',
    rangeSelectedLabel: '已选 {n} 个提交',
    applyLabel: '确定',
    cancelLabel: '取消',
    openAllDiffTip: '一页查看全部改动 (PR Multi-File Diff)',
    viewTreeTip: '切换为目录树',
    viewListTip: '切换为平铺列表',
    filterTip: '过滤文件',
    sortPath: '路径',
    sortChanges: '改动量',
    sortStatus: '状态',
    sortTip: '切换排序方式',
    refreshTip: '刷新',
    markViewedTip: '标记为已阅',
    openDiffLabel: '打开更改',
    openFileTip: '打开文件',
    copyAbsPathLabel: '复制路径',
    copyPathTip: '复制相对路径',
    stageTip: '暂存更改',
    unstageTip: '取消暂存更改',
    discardTip: '放弃更改',
    discardConfirm: '确定要放弃 "{file}" 的更改吗？此操作不可撤销。',
    discardButton: '放弃更改',
    worktreeTip: '切换 Worktree',
    worktreeWorkspaceBadge: '当前',
    worktreeHomeTip: '回到当前 Worktree',
    copyReviewForAI: '复制 {n} 条批注',
    copiedFeedback: '已复制',
    clearReviewsTip: '清空批注',
    reviewPlaceholder: '写下 Review 批注（可一键复制给 AI）...',
    viewedProgress: '已阅 {done}/{total}',
};

const EN: I18nStrings = {
    modes: {
        branch: 'Branch',
        uncommitted: 'Uncommitted',
        unstaged: 'Unstaged',
        staged: 'Staged',
        commit: 'Committed',
    },
    loading: 'Loading...',
    noRepo: 'No Git repository found in workspace',
    noChanges: 'No changes in this scope',
    noMatchFilter: 'No files match the filter',
    searchBasePlaceholder: 'Search branch, Enter for custom ref...',
    searchCommitPlaceholder: 'Search commits...',
    filterFilesPlaceholder: 'Filter by filename or path...',
    sectionBranches: 'Branches',
    sectionWorktrees: 'Worktrees',
    backToModes: 'Committed',
    noCommits: 'No commits found',
    useCustomBase: 'Use "{ref}" as baseline',
    defaultBadge: 'default',
    currentBadge: 'current',
    commitRangeHint: 'Check start & end commits for a range',
    selectRangeLabel: 'Range',
    commitsRangeLabel: '{n} commits · {from}..{to}',
    rangeSelectedLabel: '{n} commits selected',
    applyLabel: 'Apply',
    cancelLabel: 'Cancel',
    openAllDiffTip: 'Open All Changes (PR Multi-File Diff)',
    viewTreeTip: 'Switch to Tree View',
    viewListTip: 'Switch to List View',
    filterTip: 'Filter Files',
    sortPath: 'Path',
    sortChanges: 'Changes',
    sortStatus: 'Status',
    sortTip: 'Change Sort Order',
    refreshTip: 'Refresh',
    markViewedTip: 'Mark as Viewed',
    openDiffLabel: 'Open Changes',
    openFileTip: 'Open File',
    copyAbsPathLabel: 'Copy Path',
    copyPathTip: 'Copy Relative Path',
    stageTip: 'Stage Changes',
    unstageTip: 'Unstage Changes',
    discardTip: 'Discard Changes',
    discardConfirm: 'Discard uncommitted changes to "{file}"? This cannot be undone.',
    discardButton: 'Discard',
    worktreeTip: 'Switch Worktree',
    worktreeWorkspaceBadge: 'current',
    worktreeHomeTip: 'Return to current worktree',
    copyReviewForAI: 'Copy {n} comments',
    copiedFeedback: 'Copied',
    clearReviewsTip: 'Clear comments',
    reviewPlaceholder: 'Add review comment (copyable for AI)...',
    viewedProgress: 'Viewed {done}/{total}',
};

export function getStrings(): I18nStrings {
    return getLocale() === 'zh' ? ZH : EN;
}
