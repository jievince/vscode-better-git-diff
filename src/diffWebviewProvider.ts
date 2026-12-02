import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import {
    WebviewViewProvider, WebviewView, WebviewViewResolveContext, CancellationToken,
    Uri, Disposable, OutputChannel, Memento, workspace, commands, window, env,
    TextDocumentShowOptions
} from 'vscode';
import { Git, Repository } from './git/git';
import { API as GitAPI } from './typings/git';
import {
    getDefaultBranch, getDiffStatuses, diffTrees, getRecentCommits,
    getGitRepositoryFolders, getEmptyTreeId, listWorktrees, rmFile,
    MAINLINE_BRANCH_PRIORITY, IDiffStatus, IRecentCommitInfo, IWorktreeInfo, StatusCode
} from './gitHelper';
import { normalizePath } from './fsUtils';
import { debounce } from './git/decorators';
import { getStrings, I18nStrings } from './i18n';
import { ReviewCommentManager } from './reviewComments';
import { NAMESPACE } from './constants';

export type DiffMode = 'branch' | 'uncommitted' | 'unstaged' | 'staged' | 'commit';
type BranchDiffStrategy = 'mergeBase' | 'direct';
type ViewMode = 'tree' | 'list';
type SortOrder = 'path' | 'changes' | 'status';

interface BaseOption {
    ref: string;
    label: string;
    detail: string;
    isAuto?: boolean;
}

interface SerializedFile {
    srcAbsPath: string;
    dstAbsPath: string;
    dstRelPath: string;
    fileName: string;
    dirPath: string;
    status: StatusCode;
    insertions: number | null;
    deletions: number | null;
    isBinary: boolean;
}

interface SerializedWorktree {
    path: string;
    shortPath: string;
    name: string;
    branch: string;
    active: boolean;
    isPrimary: boolean;
}

interface WebviewStatePayload {
    i18n: I18nStrings;
    hasRepo: boolean;
    repoName: string;
    currentBranch: string;
    mode: DiffMode;
    baseRef: string;
    baseLabel: string;
    selectedCommit: IRecentCommitInfo | null;
    selectedCommitEnd: IRecentCommitInfo | null;
    selectedCommitCount: number;
    selectedCommitHashes: string[];
    viewMode: ViewMode;
    sortOrder: SortOrder;
    totalInsertions: number;
    totalDeletions: number;
    files: SerializedFile[];
    baseOptions: BaseOption[];
    recentCommits: IRecentCommitInfo[];
    worktrees: SerializedWorktree[];
    activeFilePath: string;
    reviewCount: number;
    loading: boolean;
    error: string | null;
}

const INDEX_REF = '';

export class DiffWebviewProvider implements WebviewViewProvider, Disposable {
    private view: WebviewView | undefined;
    private repo: Repository | undefined;
    private primaryRepoRoot = '';
    private activeRepoRoot = '';
    private currentBranch = '';
    private mode: DiffMode = 'branch';
    private baseRef = '';
    private baseLabel = '';
    private mergeBase = '';
    private selectedCommit: IRecentCommitInfo | null = null;
    private selectedCommitEnd: IRecentCommitInfo | null = null;
    private selectedCommitParent = '';
    private isUnbornHead = false;
    private emptyTreeId = '';
    private viewMode: ViewMode = 'tree';
    private sortOrder: SortOrder = 'path';

    private activeFilePath = '';

    private files: IDiffStatus[] = [];
    private baseOptions: BaseOption[] = [];
    private recentCommits: IRecentCommitInfo[] = [];
    private worktrees: IWorktreeInfo[] = [];
    private loading = false;
    private error: string | null = null;
    private metaCacheKey = '';
    private cachedAutoBase: string | undefined;
    private cachedNamedRefNames = new Set<string>();
    private isRefreshing = false;
    private pendingRefresh = false;
    private pendingForceMeta = false;

    private readonly disposables: Disposable[] = [];
    private repoWatcher: Disposable | undefined;

    constructor(
        private readonly git: Git,
        private readonly gitApi: GitAPI,
        private readonly outputChannel: OutputChannel,
        private readonly globalState: Memento,
        private readonly reviewManager: ReviewCommentManager,
        private readonly extensionPath: string,
    ) {
        this.viewMode = this.globalState.get<ViewMode>('bdv.viewMode', 'tree');
        this.sortOrder = this.globalState.get<SortOrder>('bdv.sortOrder', 'path');

        this.disposables.push(
            this.gitApi.onDidOpenRepository(() => this.scheduleRefresh()),
            this.gitApi.onDidCloseRepository(() => this.scheduleRefresh()),
            this.gitApi.onDidChangeState(() => this.scheduleRefresh()),
            this.reviewManager.onDidChangeCount(() => this.postState()),
            workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration(NAMESPACE)) {
                    void this.refresh();
                }
            }),
            window.onDidChangeActiveTextEditor(editor => {
                const fsPath = editor?.document?.uri?.fsPath;
                if (fsPath) {
                    const norm = normalizePath(fsPath);
                    if (norm !== this.activeFilePath) {
                        this.activeFilePath = norm;
                        this.postActiveFile();
                    }
                }
            }),
            workspace.onDidSaveTextDocument(() => this.scheduleRefresh()),
            workspace.onDidCreateFiles(() => this.scheduleRefresh()),
            workspace.onDidDeleteFiles(() => this.scheduleRefresh()),
            workspace.onDidRenameFiles(() => this.scheduleRefresh()),
        );
    }

    getActiveRepoRoot(): string {
        return this.activeRepoRoot;
    }

    resolveWebviewView(
        webviewView: WebviewView,
        _context: WebviewViewResolveContext,
        _token: CancellationToken,
    ): void {
        this.view = webviewView;
        webviewView.webview.options = {
            enableScripts: true,
            localResourceRoots: [Uri.file(path.join(this.extensionPath, 'resources'))],
        };
        webviewView.webview.html = this.getHtml(webviewView.webview);

        webviewView.webview.onDidReceiveMessage(async msg => {
            try {
                switch (msg.type) {
                    case 'ready':
                        await this.refresh(true);
                        break;
                    case 'refresh':
                        await this.refresh(true);
                        break;
                    case 'setMode':
                        await this.setMode(msg.mode as DiffMode);
                        break;
                    case 'selectCommit':
                        await this.selectCommit(msg.hash as string, Boolean(msg.extendRange));
                        break;
                    case 'selectCommitRange':
                        await this.selectCommitRange(msg.newerHash as string, msg.olderHash as string);
                        break;
                    case 'setBase':
                        await this.setBase(msg.ref as string, msg.label as string | undefined);
                        break;
                    case 'selectWorktree':
                        await this.selectWorktree(msg.path as string);
                        break;
                    case 'toggleViewMode':
                        this.viewMode = this.viewMode === 'tree' ? 'list' : 'tree';
                        await this.globalState.update('bdv.viewMode', this.viewMode);
                        this.postState();
                        break;
                    case 'cycleSortOrder': {
                        const order: SortOrder[] = ['path', 'changes', 'status'];
                        this.sortOrder = order[(order.indexOf(this.sortOrder) + 1) % order.length];
                        await this.globalState.update('bdv.sortOrder', this.sortOrder);
                        this.postState();
                        break;
                    }
                    case 'openDiff':
                        await this.openFileDiff(msg.dstAbsPath as string);
                        break;
                    case 'openFile':
                        await this.openRawFile(msg.dstAbsPath as string);
                        break;
                    case 'copyAbsPath':
                        await env.clipboard.writeText(msg.dstAbsPath as string);
                        break;
                    case 'copyRelPath':
                        await this.copyRelPath(msg.dstAbsPath as string);
                        break;
                    case 'stageFile':
                        await this.stageFile(msg.dstAbsPath as string);
                        break;
                    case 'unstageFile':
                        await this.unstageFile(msg.dstAbsPath as string);
                        break;
                    case 'discardFile':
                        await this.discardFile(msg.dstAbsPath as string);
                        break;
                    case 'openAllChanges':
                        await this.openAllChanges();
                        break;
                    case 'copyReviews': {
                        const ok = await this.reviewManager.copyForAI();
                        if (ok && this.view) {
                            void this.view.webview.postMessage({ type: 'reviewsCopied' });
                        }
                        break;
                    }
                    case 'clearReviews':
                        this.reviewManager.clearAll();
                        break;
                }
            } catch (e: any) {
                this.log('Action failed', e);
                this.error = this.formatGitError(e);
                this.postState();
            }
        }, undefined, this.disposables);

        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                void this.refresh();
            }
        }, undefined, this.disposables);
    }

    @debounce(450)
    private scheduleRefresh() {
        if (this.view?.visible) {
            void this.refresh();
        }
    }

    private formatGitError(err: any): string {
        const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
        return stderr || err?.message || String(err);
    }

    private log(msg: string, err?: unknown) {
        if (err) {
            this.outputChannel.appendLine(`${msg}: ${this.formatGitError(err)}`);
        } else {
            this.outputChannel.appendLine(msg);
        }
    }

    private async openRepoAt(targetRoot: string): Promise<Repository> {
        const norm = normalizePath(targetRoot);
        if (this.repo && this.activeRepoRoot === norm) {
            return this.repo;
        }
        this.activeRepoRoot = norm;
        const dotGit = await this.git.getRepositoryDotGit(norm);
        this.repo = this.git.open(norm, dotGit);
        this.currentBranch = '';
        this.baseRef = '';
        this.baseLabel = '';
        this.mergeBase = '';
        this.selectedCommit = null;
        this.selectedCommitEnd = null;
        this.selectedCommitParent = '';
        this.isUnbornHead = false;
        this.emptyTreeId = '';
        this.metaCacheKey = '';
        this.cachedAutoBase = undefined;
        this.cachedNamedRefNames.clear();

        this.repoWatcher?.dispose();
        const gitApiRepo = this.gitApi.getRepository(Uri.file(norm));
        if (gitApiRepo) {
            this.repoWatcher = gitApiRepo.state.onDidChange(() => this.scheduleRefresh());
        }
        return this.repo;
    }

    private async ensureRepository(): Promise<Repository | undefined> {
        const roots = getGitRepositoryFolders(this.gitApi, true);
        if (roots.length === 0) {
            this.repo = undefined;
            this.primaryRepoRoot = '';
            this.activeRepoRoot = '';
            this.worktrees = [];
            return undefined;
        }
        const primary = normalizePath(roots[0]);
        if (this.primaryRepoRoot !== primary) {
            this.primaryRepoRoot = primary;
            await this.openRepoAt(primary);
        } else if (!this.repo || (this.activeRepoRoot && !fs.existsSync(this.activeRepoRoot))) {
            await this.openRepoAt(primary);
        }
        return this.repo;
    }

    private getStoredBaseKey(): string {
        return `bdv.base.${this.activeRepoRoot}.${this.currentBranch}`;
    }

    async setMode(mode: DiffMode): Promise<void> {
        this.mode = mode;
        if (mode === 'commit' && !this.selectedCommit && this.recentCommits.length > 0) {
            this.selectedCommit = this.recentCommits[0];
            this.selectedCommitEnd = null;
        }
        await this.refresh();
    }

    async selectCommit(hash: string, extendRange = false): Promise<void> {
        const found = this.recentCommits.find(c => c.hash === hash) ?? null;
        if (!found) {
            return;
        }
        this.mode = 'commit';
        if (extendRange && this.selectedCommit) {
            const idxAnchor = this.recentCommits.findIndex(c => c.hash === this.selectedCommit!.hash);
            const idxClicked = this.recentCommits.findIndex(c => c.hash === found.hash);
            if (idxAnchor !== -1 && idxClicked !== -1 && idxAnchor !== idxClicked) {
                const newerIdx = Math.min(idxAnchor, idxClicked);
                const olderIdx = Math.max(idxAnchor, idxClicked);
                this.selectedCommit = this.recentCommits[newerIdx];
                this.selectedCommitEnd = this.recentCommits[olderIdx];
            } else {
                this.selectedCommit = found;
                this.selectedCommitEnd = null;
            }
        } else {
            this.selectedCommit = found;
            this.selectedCommitEnd = null;
        }
        await this.refresh();
    }

    async selectCommitRange(newerHash: string, olderHash: string): Promise<void> {
        const newer = this.recentCommits.find(c => c.hash === newerHash) ?? null;
        const older = this.recentCommits.find(c => c.hash === olderHash) ?? null;
        if (!newer) {
            return;
        }
        this.mode = 'commit';
        if (!older || newer.hash === older.hash) {
            this.selectedCommit = newer;
            this.selectedCommitEnd = null;
        } else {
            const idxA = this.recentCommits.findIndex(c => c.hash === newer.hash);
            const idxB = this.recentCommits.findIndex(c => c.hash === older.hash);
            this.selectedCommit = this.recentCommits[Math.min(idxA, idxB)];
            this.selectedCommitEnd = this.recentCommits[Math.max(idxA, idxB)];
        }
        await this.refresh();
    }

    async setBase(ref: string, label?: string): Promise<void> {
        const trimmed = ref.trim();
        if (!trimmed) {
            return;
        }
        this.mode = 'branch';
        this.baseRef = trimmed;
        this.baseLabel = label || trimmed;
        this.mergeBase = '';
        if (this.activeRepoRoot && this.currentBranch) {
            await this.globalState.update(this.getStoredBaseKey(), {
                ref: this.baseRef,
                label: this.baseLabel,
            });
        }
        await this.refresh();
    }

    async selectWorktree(wtPath: string): Promise<void> {
        if (!wtPath) {
            return;
        }
        await this.openRepoAt(wtPath);
        await this.refresh();
    }

    private getBranchDiffStrategy(): BranchDiffStrategy {
        const val = workspace.getConfiguration(NAMESPACE).get<string>('branchDiffMode', 'mergeBase');
        return val === 'direct' ? 'direct' : 'mergeBase';
    }

    private getDiffEndpoints(): { leftRef: string; rightRef: string | null } {
        const headFallback = this.isUnbornHead ? this.emptyTreeId : 'HEAD';
        switch (this.mode) {
            case 'uncommitted':
                return { leftRef: headFallback, rightRef: null };
            case 'unstaged':
                return { leftRef: INDEX_REF, rightRef: null };
            case 'staged':
                return { leftRef: headFallback, rightRef: INDEX_REF };
            case 'commit':
                return {
                    leftRef: this.selectedCommitParent || this.emptyTreeId,
                    rightRef: this.selectedCommit?.hash || headFallback,
                };
            case 'branch':
            default:
                return { leftRef: this.mergeBase || this.baseRef || headFallback, rightRef: null };
        }
    }

    async refresh(forceMeta = false): Promise<void> {
        if (this.isRefreshing) {
            this.pendingRefresh = true;
            this.pendingForceMeta = this.pendingForceMeta || forceMeta;
            return;
        }
        this.isRefreshing = true;
        try {
            await this.runRefresh(forceMeta);
        } finally {
            this.isRefreshing = false;
            if (this.pendingRefresh) {
                const nextForce = this.pendingForceMeta;
                this.pendingRefresh = false;
                this.pendingForceMeta = false;
                void this.refresh(nextForce);
            }
        }
    }

    private async runRefresh(forceMeta: boolean): Promise<void> {
        const repo = await this.ensureRepository();
        if (!repo) {
            this.files = [];
            this.baseOptions = [];
            this.recentCommits = [];
            this.worktrees = [];
            this.error = null;
            this.postState();
            return;
        }

        this.error = null;
        if (this.files.length === 0) {
            this.loading = true;
            this.postState();
        }

        try {
            const [head, headCommit] = await Promise.all([
                repo.getHEAD().catch(() => ({ type: 0, name: undefined, commit: undefined })),
                repo.exec(['rev-parse', '--verify', 'HEAD']).then(r => r.stdout.trim()).catch(() => ''),
            ]);
            this.isUnbornHead = !headCommit;
            if (this.isUnbornHead && !this.emptyTreeId) {
                this.emptyTreeId = await getEmptyTreeId(repo);
            }

            const headRef = head.name || headCommit || 'HEAD';
            const newBranch = head.name || (headCommit ? headCommit.slice(0, 7) : 'HEAD');
            const nextMetaKey = `${this.activeRepoRoot}|${head.name || ''}|${headCommit}`;
            const needMeta = forceMeta || nextMetaKey !== this.metaCacheKey;

            if (newBranch !== this.currentBranch) {
                this.currentBranch = newBranch;
                const stored = this.globalState.get<{ ref: string; label: string }>(this.getStoredBaseKey());
                if (stored?.ref) {
                    this.baseRef = stored.ref;
                    this.baseLabel = stored.label || stored.ref;
                } else {
                    this.baseRef = '';
                    this.baseLabel = '';
                }
            }

            if (needMeta) {
                const [refs, recentCommits, worktrees] = await Promise.all([
                    repo.getRefs().catch(() => []),
                    getRecentCommits(repo, 30).catch(() => [] as IRecentCommitInfo[]),
                    listWorktrees(repo).catch(() => [] as IWorktreeInfo[]),
                ]);
                this.worktrees = worktrees;
                this.recentCommits = recentCommits;

                const autoBase = await getDefaultBranch(repo, head, refs).catch(() => undefined);
                this.cachedAutoBase = autoBase;

                const baseOptions: BaseOption[] = [];
                const seenRefs = new Set<string>();
                const mainlineSet = new Set(MAINLINE_BRANCH_PRIORITY);
                const namedRefs = refs.filter(r => r.name);
                this.cachedNamedRefNames = new Set(namedRefs.map(r => r.name!));
                const s = getStrings();

                if (autoBase) {
                    seenRefs.add(autoBase);
                    baseOptions.push({
                        ref: autoBase,
                        label: autoBase,
                        detail: s.defaultBadge,
                        isAuto: true,
                    });
                }
                const mainlineRefs = namedRefs
                    .filter(r => r.name && mainlineSet.has(r.name) && !seenRefs.has(r.name))
                    .sort((a, b) => MAINLINE_BRANCH_PRIORITY.indexOf(a.name!) - MAINLINE_BRANCH_PRIORITY.indexOf(b.name!));
                for (const r of mainlineRefs) {
                    seenRefs.add(r.name!);
                    baseOptions.push({
                        ref: r.name!,
                        label: r.name!,
                        detail: (r.commit || '').slice(0, 7),
                    });
                }
                this.baseOptions = baseOptions;
                this.metaCacheKey = nextMetaKey;
            }

            if (this.baseRef && !this.cachedNamedRefNames.has(this.baseRef)) {
                try {
                    await repo.exec(['rev-parse', '--verify', `${this.baseRef}^{commit}`]);
                } catch {
                    this.baseRef = '';
                    this.baseLabel = '';
                }
            }
            if (!this.baseRef) {
                const fallbackBase = this.cachedAutoBase || this.baseOptions[0]?.ref;
                this.baseRef = fallbackBase || (this.isUnbornHead ? this.emptyTreeId : 'HEAD');
                this.baseLabel = fallbackBase || 'HEAD';
            }

            if (this.mode === 'branch') {
                const strategy = this.getBranchDiffStrategy();
                if (this.isUnbornHead) {
                    this.mergeBase = this.emptyTreeId;
                } else if (strategy === 'direct' || this.baseRef === head.name || this.baseRef === 'HEAD') {
                    this.mergeBase = this.baseRef;
                } else if (needMeta || !this.mergeBase) {
                    try {
                        this.mergeBase = (await repo.getMergeBase(headRef, this.baseRef)) || this.baseRef;
                    } catch {
                        this.mergeBase = this.baseRef;
                    }
                }
            }

            if (this.mode === 'commit') {
                if (this.recentCommits.length === 0) {
                    this.selectedCommit = null;
                    this.selectedCommitEnd = null;
                    this.files = [];
                    return;
                }
                if (!this.selectedCommit || !this.recentCommits.some(c => c.hash === this.selectedCommit!.hash)) {
                    this.selectedCommit = this.recentCommits[0];
                    this.selectedCommitEnd = null;
                }
                if (this.selectedCommitEnd && !this.recentCommits.some(c => c.hash === this.selectedCommitEnd!.hash)) {
                    this.selectedCommitEnd = null;
                }
                const olderCommit = this.selectedCommitEnd || this.selectedCommit;
                if (olderCommit) {
                    try {
                        const res = await repo.exec(['rev-parse', `${olderCommit.hash}^`]);
                        this.selectedCommitParent = res.stdout.trim();
                    } catch {
                        this.selectedCommitParent = this.emptyTreeId || await getEmptyTreeId(repo);
                    }
                }
            }

            const { leftRef, rightRef } = this.getDiffEndpoints();
            if (rightRef === INDEX_REF) {
                this.files = await getDiffStatuses(repo, leftRef, true, 50, true, true, true);
            } else if (rightRef !== null) {
                this.files = await diffTrees(repo, leftRef, rightRef, true, 50, true);
            } else {
                this.files = await getDiffStatuses(repo, leftRef, true, 50, false, false, true);
            }
            this.files = this.files.filter(f => !f.isSubmodule);
        } catch (e: any) {
            this.log('Refresh failed', e);
            this.error = this.formatGitError(e);
            this.files = [];
        } finally {
            this.loading = false;
            this.postState();
        }
    }

    private postActiveFile(): void {
        if (!this.view) {
            return;
        }
        void this.view.webview.postMessage({ type: 'activeFile', path: this.activeFilePath });
    }

    private async openFileDiff(dstAbsPath: string): Promise<void> {
        const file = this.files.find(f => f.dstAbsPath === dstAbsPath);
        if (!file) {
            return;
        }
        this.activeFilePath = normalizePath(file.dstAbsPath);
        this.postActiveFile();
        const { leftRef, rightRef } = this.getDiffEndpoints();
        const right = rightRef === null
            ? Uri.file(file.dstAbsPath)
            : this.gitApi.toGitUri(Uri.file(file.dstAbsPath), rightRef);
        const left = this.gitApi.toGitUri(Uri.file(file.srcAbsPath), leftRef);
        const options: TextDocumentShowOptions = { preview: true };

        if (file.status === 'U' || file.status === 'A') {
            await commands.executeCommand('vscode.open', right, options);
            return;
        }
        if (file.status === 'D') {
            await commands.executeCommand('vscode.open', left, options);
            return;
        }
        const filename = path.basename(file.dstAbsPath);
        const rightLabel = rightRef === null
            ? 'Working Tree'
            : (rightRef === INDEX_REF ? 'Staged' : rightRef.slice(0, 7));
        await commands.executeCommand('vscode.diff', left, right, `${filename} (${rightLabel})`, options);
    }

    private async openRawFile(dstAbsPath: string): Promise<void> {
        await commands.executeCommand('vscode.open', Uri.file(dstAbsPath), { preview: false });
    }

    private async copyRelPath(dstAbsPath: string): Promise<void> {
        const rel = this.activeRepoRoot
            ? path.relative(this.activeRepoRoot, dstAbsPath).split(path.sep).join('/')
            : dstAbsPath;
        await env.clipboard.writeText(rel);
    }

    private async stageFile(dstAbsPath: string): Promise<void> {
        if (!this.repo) {
            return;
        }
        await this.repo.exec(['add', '-A', '--', dstAbsPath]);
        await this.refresh();
    }

    private async unstageFile(dstAbsPath: string): Promise<void> {
        if (!this.repo) {
            return;
        }
        try {
            await this.repo.exec(['reset', 'HEAD', '--', dstAbsPath]);
        } catch {
            await this.repo.exec(['rm', '--cached', '--', dstAbsPath]);
        }
        await this.refresh();
    }

    private async discardFile(dstAbsPath: string): Promise<void> {
        if (!this.repo) {
            return;
        }
        const file = this.files.find(f => f.dstAbsPath === dstAbsPath);
        if (!file) {
            return;
        }
        const s = getStrings();
        const fileName = path.basename(dstAbsPath);
        const confirmed = await window.showWarningMessage(
            s.discardConfirm.replace('{file}', fileName),
            { modal: true },
            s.discardButton,
        );
        if (confirmed !== s.discardButton) {
            return;
        }
        if (file.status === 'U') {
            await fs.promises.unlink(dstAbsPath).catch(() => undefined);
        } else if (file.status === 'A') {
            await rmFile(this.repo, dstAbsPath);
        } else if (file.status === 'R') {
            await this.repo.exec(['checkout', 'HEAD', '--', file.srcAbsPath]);
            await rmFile(this.repo, dstAbsPath).catch(() => fs.promises.unlink(dstAbsPath).catch(() => undefined));
        } else if (this.mode === 'unstaged') {
            await this.repo.exec(['checkout', '--', dstAbsPath]);
        } else {
            await this.repo.exec(['checkout', 'HEAD', '--', dstAbsPath]);
        }
        await this.refresh();
    }

    async openAllChanges(): Promise<void> {
        if (this.files.length === 0) {
            return;
        }
        const { leftRef, rightRef } = this.getDiffEndpoints();
        const resources: [Uri, Uri | undefined, Uri | undefined][] = [];

        for (const file of this.files) {
            const right = rightRef === null
                ? Uri.file(file.dstAbsPath)
                : this.gitApi.toGitUri(Uri.file(file.dstAbsPath), rightRef);
            const left = this.gitApi.toGitUri(Uri.file(file.srcAbsPath), leftRef);

            if (file.status === 'A' || file.status === 'U') {
                resources.push([right, undefined, right]);
            } else if (file.status === 'D') {
                resources.push([Uri.file(file.srcAbsPath), left, undefined]);
            } else {
                resources.push([right, left, right]);
            }
        }

        const title = this.mode === 'branch'
            ? `Diff vs ${this.baseLabel || this.baseRef}`
            : this.mode === 'commit' && this.selectedCommit
                ? (this.selectedCommitEnd
                    ? `Commits ${this.selectedCommitEnd.shortHash}..${this.selectedCommit.shortHash}`
                    : `Commit ${this.selectedCommit.shortHash}`)
                : `Changes (${this.mode})`;
        await commands.executeCommand('vscode.changes', title, resources);
    }

    private postState(): void {
        if (!this.view) {
            return;
        }
        let totalInsertions = 0;
        let totalDeletions = 0;

        const serializedFiles: SerializedFile[] = this.files.map(f => {
            const rel = path.relative(this.activeRepoRoot, f.dstAbsPath).split(path.sep).join('/');
            const dir = path.dirname(rel);
            const ins = f.stats?.insertions ?? null;
            const del = f.stats?.deletions ?? null;
            if (ins) {
                totalInsertions += ins;
            }
            if (del) {
                totalDeletions += del;
            }
            const fileName = path.basename(f.dstAbsPath);
            return {
                srcAbsPath: f.srcAbsPath,
                dstAbsPath: f.dstAbsPath,
                dstRelPath: rel,
                fileName,
                dirPath: dir === '.' ? '' : dir,
                status: f.status,
                insertions: ins,
                deletions: del,
                isBinary: f.stats?.isBinary ?? false,
            };
        });

        const homeDir = process.env.HOME || process.env.USERPROFILE || '';
        const shortenPath = (p: string) => {
            if (homeDir && p.startsWith(homeDir)) {
                return '~' + p.slice(homeDir.length);
            }
            return p;
        };
        const serializedWorktrees: SerializedWorktree[] = this.worktrees
            .map(wt => {
                const normWt = normalizePath(wt.path);
                return {
                    path: wt.path,
                    shortPath: shortenPath(wt.path),
                    name: path.basename(wt.path),
                    branch: wt.branch || wt.head.slice(0, 7),
                    active: normWt === this.activeRepoRoot,
                    isPrimary: normWt === this.primaryRepoRoot,
                };
            })
            .sort((a, b) => (a.isPrimary === b.isPrimary ? a.name.localeCompare(b.name) : (a.isPrimary ? -1 : 1)));

        let selectedCommitCount = this.selectedCommit ? 1 : 0;
        const selectedCommitHashes: string[] = [];
        if (this.selectedCommit) {
            const idxNew = this.recentCommits.findIndex(c => c.hash === this.selectedCommit!.hash);
            const idxOld = this.selectedCommitEnd
                ? this.recentCommits.findIndex(c => c.hash === this.selectedCommitEnd!.hash)
                : idxNew;
            if (idxNew !== -1 && idxOld !== -1) {
                const start = Math.min(idxNew, idxOld);
                const end = Math.max(idxNew, idxOld);
                selectedCommitCount = end - start + 1;
                for (let i = start; i <= end; i++) {
                    selectedCommitHashes.push(this.recentCommits[i].hash);
                }
            } else {
                selectedCommitHashes.push(this.selectedCommit.hash);
                if (this.selectedCommitEnd) {
                    selectedCommitHashes.push(this.selectedCommitEnd.hash);
                }
            }
        }

        const payload: WebviewStatePayload = {
            i18n: getStrings(),
            hasRepo: !!this.repo,
            repoName: this.activeRepoRoot ? path.basename(this.activeRepoRoot) : '',
            currentBranch: this.currentBranch,
            mode: this.mode,
            baseRef: this.baseRef,
            baseLabel: this.baseLabel || this.baseRef,
            selectedCommit: this.selectedCommit,
            selectedCommitEnd: this.selectedCommitEnd,
            selectedCommitCount,
            selectedCommitHashes,
            viewMode: this.viewMode,
            sortOrder: this.sortOrder,
            totalInsertions,
            totalDeletions,
            files: serializedFiles,
            baseOptions: this.baseOptions,
            recentCommits: this.recentCommits,
            worktrees: serializedWorktrees,
            activeFilePath: this.activeFilePath,
            reviewCount: this.reviewManager.count,
            loading: this.loading,
            error: this.error,
        };

        void this.view.webview.postMessage({ type: 'state', payload });
    }

    private getHtml(webview: WebviewView['webview']): string {
        const nonce = crypto.randomBytes(16).toString('base64');
        const csp = `default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';`;

        return /* html */ `<!DOCTYPE html>
<html>
<head>
<meta charset="UTF-8" />
<meta http-equiv="Content-Security-Policy" content="${csp}" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<style>
  :root {
    --pill-radius: 999px;
    --green: var(--vscode-gitDecoration-addedResourceForeground, #16a34a);
    --red: var(--vscode-gitDecoration-deletedResourceForeground, #dc2626);
    --amber: var(--vscode-gitDecoration-modifiedResourceForeground, #d97706);
    --teal: var(--vscode-gitDecoration-untrackedResourceForeground, #0d9488);
    --border: var(--vscode-panel-border, rgba(128,128,128,0.22));
    --surface: var(--vscode-sideBar-background);
    --hover: var(--vscode-list-hoverBackground);
    --menu-bg: var(--vscode-menu-background, var(--vscode-editorWidget-background));
    --menu-fg: var(--vscode-menu-foreground, var(--vscode-foreground));
    --menu-border: var(--vscode-menu-border, var(--border));
    --muted: var(--vscode-descriptionForeground);
    --accent: var(--vscode-focusBorder, #3b82f6);
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size, 13px);
    color: var(--vscode-foreground);
    background: var(--surface);
    user-select: none;
    overflow-x: hidden;
  }

  .toolbar {
    position: sticky;
    top: 0;
    z-index: 20;
    background: var(--surface);
    border-bottom: 1px solid var(--border);
    padding: 7px 8px 6px 8px;
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 4px;
    min-width: 0;
  }
  .row-left {
    display: flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    flex: 1;
  }
  .row-actions {
    display: flex;
    align-items: center;
    gap: 1px;
    flex-shrink: 0;
  }

  .pill {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 7px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--vscode-input-background, rgba(128,128,128,0.08));
    color: var(--vscode-foreground);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 18px;
  }
  .pill:hover { background: var(--hover); }
  .pill .chev, .mode-btn .chev, .sub-btn .chev { opacity: 0.6; font-size: 10px; flex-shrink: 0; }
  .pill-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  /* Style C: Borderless bold mode trigger on Row 1 */
  .mode-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px 6px 2px 4px;
    margin-left: -4px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--vscode-foreground);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
    flex-shrink: 0;
    line-height: 18px;
  }
  .mode-btn:hover { background: var(--hover); }

  /* Row 2: 6px lightweight rounded-rectangle triggers (target + worktree) */
  .sub-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
  }
  .sub-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 8px;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: var(--vscode-input-background, rgba(128,128,128,0.06));
    color: var(--vscode-foreground);
    font-size: 12px;
    font-weight: 450;
    cursor: pointer;
    min-width: 0;
    max-width: 100%;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    line-height: 18px;
  }
  .sub-btn:hover { background: var(--hover); border-color: var(--muted); }
  .sub-btn svg {
    width: 12px;
    height: 12px;
    stroke: currentColor;
    fill: none;
    stroke-width: 1.8;
    stroke-linecap: round;
    stroke-linejoin: round;
    opacity: 0.72;
    flex-shrink: 0;
  }
  .wt-btn { max-width: 46%; flex-shrink: 0; color: var(--muted); }
  .wt-btn.non-primary { color: var(--vscode-foreground); border-color: var(--accent); }

  .stats {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 12px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  .ins { color: var(--green); }
  .del { color: var(--red); }

  .icon-btn {
    width: 22px;
    height: 22px;
    border: none;
    background: transparent;
    color: var(--vscode-foreground);
    border-radius: 5px;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    opacity: 0.78;
    flex-shrink: 0;
  }
  .icon-btn:hover { background: var(--hover); opacity: 1; }
  .icon-btn.active { color: var(--accent); opacity: 1; }
  .icon-btn svg {
    width: 14px;
    height: 14px;
    stroke: currentColor;
    fill: none;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .filter-bar {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .filter-input {
    flex: 1;
    min-width: 0;
    padding: 3px 7px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-size: 12px;
    outline: none;
  }
  .filter-input:focus { border-color: var(--accent); }

  .review-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 3px 6px 3px 8px;
    border-radius: 6px;
    background: var(--vscode-input-background, rgba(128,128,128,0.08));
    border: 1px solid var(--border);
    font-size: 12px;
  }
  .review-copy-btn {
    flex: 1;
    border: none;
    background: transparent;
    color: var(--vscode-foreground);
    font-size: 12px;
    font-weight: 500;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .review-copy-btn:hover { color: var(--accent); }
  .review-copy-btn.copied { color: var(--green); }
  .ctx-menu {
    position: fixed;
    z-index: 60;
    min-width: 150px;
    background: var(--menu-bg);
    color: var(--menu-fg);
    border: 1px solid var(--menu-border);
    border-radius: 7px;
    box-shadow: 0 6px 20px rgba(0,0,0,0.24);
    padding: 4px;
  }

  .meta-strip {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-size: 11px;
    color: var(--muted);
    padding: 0 2px;
  }

  /* Dropdowns */
  .dropdown-backdrop { position: fixed; inset: 0; z-index: 40; }
  .dropdown {
    position: fixed;
    left: 8px;
    right: 8px;
    top: 36px;
    z-index: 50;
    background: var(--menu-bg);
    color: var(--menu-fg);
    border: 1px solid var(--menu-border);
    border-radius: 10px;
    box-shadow: 0 8px 24px rgba(0,0,0,0.22);
    padding: 4px;
    max-height: min(320px, calc(100vh - 68px));
    overflow-y: auto;
    overscroll-behavior: contain;
  }
  .dropdown.mode-menu { left: 8px; right: auto; width: 122px; overflow-y: visible; }
  .dropdown.side-submenu { left: 134px; right: 8px; z-index: 55; display: flex; flex-direction: column; overflow: hidden; padding: 0; }
  .dropdown.commits-menu { display: flex; flex-direction: column; overflow: hidden; padding: 0; }
  .commits-head { padding: 6px 6px 4px 6px; flex-shrink: 0; }
  .commits-head-row { display: flex; align-items: center; gap: 5px; }
  .commits-head-row .search-box { margin-bottom: 0; flex: 1; min-width: 0; }
  .range-toggle-btn {
    padding: 4px 8px;
    font-size: 11px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
    flex-shrink: 0;
    white-space: nowrap;
  }
  .range-toggle-btn:hover { background: var(--hover); color: var(--vscode-foreground); }
  .range-toggle-btn.active { border-color: var(--accent); color: var(--accent); background: var(--hover); }
  .commits-scroll { overflow-y: auto; overscroll-behavior: contain; padding: 0 4px 4px 4px; flex: 1; min-height: 0; }
  .commit-cb {
    width: 14px;
    height: 14px;
    border-radius: 4px;
    border: 1.5px solid var(--muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
    font-size: 10px;
    line-height: 1;
    color: transparent;
    transition: background 0.08s, border-color 0.08s;
  }
  .commit-cb:hover { border-color: var(--accent); }
  .commit-cb.checked {
    background: var(--accent);
    border-color: var(--accent);
    color: #ffffff;
  }
  .range-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 6px 8px;
    border-top: 1px solid var(--border);
    background: var(--menu-bg);
    flex-shrink: 0;
  }
  .range-count { font-size: 11px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .range-actions { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
  .range-btn {
    padding: 3px 9px;
    font-size: 11.5px;
    font-weight: 500;
    border-radius: 6px;
    border: 1px solid var(--border);
    background: transparent;
    color: var(--vscode-foreground);
    cursor: pointer;
  }
  .range-btn:hover { background: var(--hover); }
  .range-btn.primary {
    background: var(--green);
    border-color: var(--green);
    color: #ffffff;
  }
  .range-btn.primary:hover { filter: brightness(1.06); }
  .menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 9px;
    border-radius: 6px;
    cursor: pointer;
    font-size: 12.5px;
    line-height: 18px;
  }
  .menu-item:hover { background: var(--hover); }
  .menu-item.in-range { background: var(--vscode-list-inactiveSelectionBackground, var(--hover)); }
  .menu-hint {
    font-size: 11px;
    color: var(--muted);
    padding: 2px 8px 4px 8px;
    opacity: 0.85;
  }
  .menu-item-left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .menu-item-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .menu-item-detail {
    font-size: 11px;
    color: var(--muted);
    flex-shrink: 0;
    max-width: 85px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .menu-check { font-size: 12px; color: var(--accent); flex-shrink: 0; }
  .menu-sep { height: 1px; background: var(--border); margin: 4px 6px; }
  .menu-section { font-size: 11px; color: var(--muted); padding: 5px 9px 2px 9px; font-weight: 600; }
  .menu-back {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 5px 9px;
    font-size: 12px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    border-radius: 6px;
  }
  .menu-back:hover { background: var(--hover); color: var(--vscode-foreground); }
  .search-box {
    width: 100%;
    padding: 5px 8px;
    margin-bottom: 4px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: var(--vscode-input-background);
    color: var(--vscode-input-foreground);
    font-size: 12px;
    outline: none;
  }
  .search-box:focus { border-color: var(--accent); }

  /* Native VS Code tree look: fixed 22px row height, zero hover jitter */
  .file-list { padding: 3px 0 18px 0; }
  .file-row, .folder-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 8px;
    cursor: pointer;
    height: 22px;
    line-height: 22px;
    overflow: hidden;
  }
  .file-row:hover, .folder-row:hover { background: var(--hover); }
  .file-row.active {
    background: var(--vscode-list-inactiveSelectionBackground, var(--hover));
    box-shadow: inset 2px 0 0 var(--accent);
  }
  .file-row.viewed { opacity: 0.48; }
  .file-row.viewed:hover { opacity: 0.85; }

  .indent-guides {
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    pointer-events: none;
  }
  .indent-guide {
    position: absolute;
    top: 0;
    bottom: 0;
    width: 1px;
    background: rgba(128, 128, 128, 0.14);
  }

  /* Git status badge icons (matching Git Tree Compare) */
  .status-badge {
    width: 14px;
    height: 14px;
    flex-shrink: 0;
    display: block;
  }

  .file-main {
    display: flex;
    align-items: baseline;
    gap: 5px;
    min-width: 0;
    flex: 1;
    overflow: hidden;
  }
  .file-name {
    font-weight: 400;
    color: var(--vscode-foreground);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
    max-width: 74%;
  }
  .file-name.full { max-width: 100%; }
  .file-name.deleted { color: var(--muted); text-decoration: line-through; }
  .file-dir {
    font-size: 11px;
    color: var(--muted);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }

  .file-stats {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 11px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    flex-shrink: 0;
  }
  /* Hide stats with visibility:hidden on hover -> zero layout jump AND zero half-clipped numbers */
  .file-row:hover .file-stats { visibility: hidden; }
  .file-actions {
    position: absolute;
    right: 6px;
    top: 0;
    bottom: 0;
    display: none;
    align-items: center;
    gap: 1px;
  }
  .file-row:hover .file-actions { display: inline-flex; }

  .folder-row { font-size: 12.5px; color: var(--vscode-foreground); font-weight: 400; }
  .folder-chev {
    width: 14px;
    height: 14px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--vscode-foreground);
    opacity: 0.7;
    flex-shrink: 0;
  }
  .folder-chev svg { width: 12px; height: 12px; stroke: currentColor; fill: none; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .folder-icon { width: 14px; height: 14px; stroke: var(--vscode-foreground); opacity: 0.75; fill: none; stroke-width: 1.3; flex-shrink: 0; }
  .folder-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
  .folder-count { font-size: 11px; color: var(--muted); flex-shrink: 0; opacity: 0.8; }
  .wt-badge {
    font-size: 10px;
    padding: 0 5px;
    line-height: 15px;
    border-radius: 999px;
    border: 1px solid var(--border);
    color: var(--muted);
    flex-shrink: 0;
  }
  .wt-path {
    font-size: 11px;
    color: var(--muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
    opacity: 0.78;
  }

  .empty { padding: 24px 12px; text-align: center; color: var(--muted); font-size: 12px; line-height: 1.5; }
  .error-box {
    margin: 8px;
    padding: 8px 10px;
    border-radius: 6px;
    background: rgba(220,38,38,0.12);
    color: var(--red);
    font-size: 12px;
    word-break: break-word;
  }
</style>
</head>
<body>
  <div id="app">
    <div id="toolbar"></div>
    <div id="overlays"></div>
    <div id="body"></div>
  </div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();

let state = null;
let openMenu = null; // null | 'mode' | 'commits' | 'base' | 'worktree'
let commitsSubmenuOpen = false;
let submenuTimer = null;
let commitRangeMode = false; // toggled via "Range" button
let rangeAnchorIdx = null;   // hotel check-in index in state.recentCommits
let rangeEndIdx = null;      // hotel check-out index in state.recentCommits
let dropdownTop = 38;
let ctxMenu = null; // null | { x, y, path, status }
let copiedJustNow = false;
let copiedTimer = null;
let baseQuery = '';
let commitQuery = '';
let showFilter = false;
let fileFilter = '';
let collapsedFolders = new Set();

const STATUS_RANK = { M: 0, A: 1, U: 2, D: 3, R: 4, T: 5, C: 6 };

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtNum(n) { return n.toLocaleString('en-US'); }

function renderStats(ins, del, isBinary) {
  if (isBinary) return '<span class="file-stats" style="color:var(--muted)">bin</span>';
  let html = '<span class="file-stats">';
  if (ins > 0) html += '<span class="ins">+' + fmtNum(ins) + '</span>';
  if (del > 0) html += '<span class="del">-' + fmtNum(del) + '</span>';
  html += '</span>';
  return html;
}

function getFilteredSortedFiles() {
  if (!state) return [];
  const q = fileFilter.trim().toLowerCase();
  let list = q
    ? state.files.filter(f => f.dstRelPath.toLowerCase().includes(q) || f.fileName.toLowerCase().includes(q))
    : state.files.slice();

  if (state.sortOrder === 'changes') {
    list.sort((a, b) => ((b.insertions || 0) + (b.deletions || 0)) - ((a.insertions || 0) + (a.deletions || 0)) || a.dstRelPath.localeCompare(b.dstRelPath));
  } else if (state.sortOrder === 'status') {
    list.sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || a.dstRelPath.localeCompare(b.dstRelPath));
  } else {
    list.sort((a, b) => a.dstRelPath.localeCompare(b.dstRelPath));
  }
  return list;
}

function renderFileActions(f) {
  const t = state.i18n;
  const canStage = state.mode === 'unstaged' || state.mode === 'uncommitted';
  const canUnstage = state.mode === 'staged';
  const canDiscard = state.mode === 'unstaged' || state.mode === 'uncommitted';

  let html = '<span class="file-actions">';
  if (f.status !== 'D') {
    html += '<button class="icon-btn" data-act="openFile" data-path="' + esc(f.dstAbsPath) + '" title="' + esc(t.openFileTip) + '">'
      + '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg></button>';
  }
  if (canDiscard) {
    html += '<button class="icon-btn" data-act="discardFile" data-path="' + esc(f.dstAbsPath) + '" title="' + esc(t.discardTip) + '">'
      + '<svg viewBox="0 0 24 24"><polyline points="9 14 4 9 9 4"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg></button>';
  }
  if (canStage) {
    html += '<button class="icon-btn" data-act="stageFile" data-path="' + esc(f.dstAbsPath) + '" title="' + esc(t.stageTip) + '">'
      + '<svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg></button>';
  }
  if (canUnstage) {
    html += '<button class="icon-btn" data-act="unstageFile" data-path="' + esc(f.dstAbsPath) + '" title="' + esc(t.unstageTip) + '">'
      + '<svg viewBox="0 0 24 24"><line x1="5" y1="12" x2="19" y2="12"/></svg></button>';
  }
  html += '</span>';
  return html;
}

function renderIndentGuides(depth) {
  if (depth <= 0) return '';
  let html = '<span class="indent-guides">';
  for (let i = 0; i < depth; i++) {
    html += '<span class="indent-guide" style="left:' + (14 + i * 8) + 'px"></span>';
  }
  html += '</span>';
  return html;
}

const STATUS_BADGE_COLORS = {
  A: '#3c8746',
  M: '#1B80B2',
  D: '#9E121D',
  R: '#CC6633',
  U: '#6C6C6C',
  C: '#7F4E7E',
  T: '#E700EF',
};

function renderStatusBadge(status) {
  const fill = STATUS_BADGE_COLORS[status] || '#6C6C6C';
  return '<svg class="status-badge" viewBox="0 0 100 100" aria-hidden="true">'
    + '<rect fill="' + fill + '" x="0" y="0" width="100" height="100" rx="35" ry="35"/>'
    + '<text x="50" y="75" font-size="75" text-anchor="middle" style="font-family:Menlo,Monaco,Consolas,monospace;" fill="#ffffff">' + esc(status) + '</text>'
    + '</svg>';
}

const FOLDER_ICON_SVG = '<svg class="folder-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M1.5 3.5A1 1 0 0 1 2.5 2.5h3.7l1.3 1.5h6a1 1 0 0 1 1 1v7.5a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-9z" stroke-linejoin="round"/></svg>';

function renderFileRow(f, depth, showDir) {
  const isActive = state.activeFilePath && f.dstAbsPath === state.activeFilePath;
  const padLeft = 10 + depth * 8;
  return '<div class="file-row' + (isActive ? ' active' : '') + '" data-file="' + esc(f.dstAbsPath) + '" style="padding-left:' + padLeft + 'px" title="' + esc(f.dstRelPath) + '">'
    + renderIndentGuides(depth)
    + renderStatusBadge(f.status)
    + '<span class="file-main">'
    + '<span class="file-name' + (f.status === 'D' ? ' deleted' : '') + (showDir ? '' : ' full') + '">' + esc(f.fileName) + '</span>'
    + (showDir && f.dirPath ? '<span class="file-dir">' + esc(f.dirPath) + '</span>' : '')
    + '</span>'
    + renderStats(f.insertions || 0, f.deletions || 0, f.isBinary)
    + renderFileActions(f)
    + '</div>';
}

function buildTree(files) {
  const root = { name: '', path: '', folders: new Map(), files: [] };
  for (const f of files) {
    const parts = f.dirPath ? f.dirPath.split('/') : [];
    let node = root;
    let curPath = '';
    for (const part of parts) {
      curPath = curPath ? curPath + '/' + part : part;
      if (!node.folders.has(part)) {
        node.folders.set(part, { name: part, path: curPath, folders: new Map(), files: [] });
      }
      node = node.folders.get(part);
    }
    node.files.push(f);
  }
  function compact(node) {
    for (const [key, child] of Array.from(node.folders.entries())) {
      compact(child);
      if (child.files.length === 0 && child.folders.size === 1) {
        const [, onlyGrand] = Array.from(child.folders.entries())[0];
        onlyGrand.name = child.name + '/' + onlyGrand.name;
        node.folders.delete(key);
        node.folders.set(onlyGrand.name, onlyGrand);
      }
    }
  }
  compact(root);
  return root;
}

function countTreeFiles(node) {
  let c = node.files.length;
  for (const child of node.folders.values()) c += countTreeFiles(child);
  return c;
}

function sumTreeChanges(node) {
  let total = 0;
  for (const f of node.files) total += (f.insertions || 0) + (f.deletions || 0);
  for (const child of node.folders.values()) total += sumTreeChanges(child);
  return total;
}

function renderTreeNodes(node, depth) {
  let html = '';
  const folderList = Array.from(node.folders.values()).sort((a, b) => {
    if (state.sortOrder === 'changes') {
      return sumTreeChanges(b) - sumTreeChanges(a) || a.name.localeCompare(b.name);
    }
    return a.name.localeCompare(b.name);
  });
  for (const folder of folderList) {
    const collapsed = collapsedFolders.has(folder.path);
    const pad = 8 + depth * 8;
    const chevSvg = collapsed
      ? '<svg viewBox="0 0 16 16"><polyline points="6 4 10 8 6 12"/></svg>'
      : '<svg viewBox="0 0 16 16"><polyline points="4 6 8 10 12 6"/></svg>';
    html += '<div class="folder-row" data-folder="' + esc(folder.path) + '" style="padding-left:' + pad + 'px" title="' + esc(folder.path) + '">'
      + renderIndentGuides(depth)
      + '<span class="folder-chev">' + chevSvg + '</span>'
      + FOLDER_ICON_SVG
      + '<span class="folder-name">' + esc(folder.name) + '</span>'
      + '<span class="folder-count">' + countTreeFiles(folder) + '</span>'
      + '</div>';
    if (!collapsed) {
      html += renderTreeNodes(folder, depth + 1);
    }
  }
  for (const f of node.files) {
    html += renderFileRow(f, depth, false);
  }
  return html;
}

function resetRangeDraft() {
  commitRangeMode = false;
  rangeAnchorIdx = null;
  rangeEndIdx = null;
}

function getDraftRangeBounds() {
  if (rangeAnchorIdx === null) return null;
  const end = rangeEndIdx === null ? rangeAnchorIdx : rangeEndIdx;
  return { start: Math.min(rangeAnchorIdx, end), end: Math.max(rangeAnchorIdx, end) };
}

function renderToolbar() {
  const el = document.getElementById('toolbar');
  if (!state || !state.hasRepo) {
    el.innerHTML = '';
    return;
  }
  const t = state.i18n;
  const modeLabel = t.modes[state.mode] || t.modes.branch;
  const totalStats = '<span class="stats">'
    + (state.totalInsertions > 0 ? '<span class="ins">+' + fmtNum(state.totalInsertions) + '</span>' : '')
    + (state.totalDeletions > 0 ? '<span class="del">-' + fmtNum(state.totalDeletions) + '</span>' : '')
    + '</span>';

  const sortLabel = state.sortOrder === 'changes' ? t.sortChanges : (state.sortOrder === 'status' ? t.sortStatus : t.sortPath);

  const activeWt = state.worktrees.find(w => w.active);
  const wtBtn = state.worktrees.length > 1 && activeWt
    ? '<button class="sub-btn wt-btn' + (!activeWt.isPrimary ? ' non-primary' : '') + '" data-act="openWorktreeMenu" title="' + esc(t.worktreeTip + ': ' + activeWt.name + ' (' + activeWt.shortPath + ')') + '">'
      + '<svg viewBox="0 0 24 24"><line x1="6" y1="3" x2="6" y2="15"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>'
      + '<span class="pill-text">' + esc(activeWt.name) + '</span><span class="chev">▾</span></button>'
    : '';

  let targetPill = '';
  if (state.mode === 'branch') {
    targetPill = '<button class="sub-btn" data-act="openBaseMenu" title="' + esc(state.baseLabel || state.baseRef) + '">'
      + '<span class="pill-text">' + esc(state.baseLabel || state.baseRef) + '</span>'
      + '<span class="chev">▾</span>'
      + '</button>';
  } else if (state.mode === 'commit' && state.selectedCommit) {
    const isRange = state.selectedCommitEnd && state.selectedCommitCount > 1;
    const commitPillLabel = isRange
      ? t.commitsRangeLabel
          .replace('{n}', String(state.selectedCommitCount))
          .replace('{from}', state.selectedCommitEnd.shortHash)
          .replace('{to}', state.selectedCommit.shortHash)
      : (state.selectedCommit.subject || state.selectedCommit.shortHash);
    const commitPillTip = isRange
      ? state.selectedCommitEnd.shortHash + '..' + state.selectedCommit.shortHash
      : (state.selectedCommit.shortHash + ' · ' + state.selectedCommit.subject);
    targetPill = '<button class="sub-btn" data-act="openCommitsMenu" title="' + esc(commitPillTip) + '">'
      + '<span class="pill-text">' + esc(commitPillLabel) + '</span>'
      + '<span class="chev">▾</span>'
      + '</button>';
  }

  const filterBar = showFilter
    ? '<div class="filter-bar">'
      + '<input class="filter-input" id="file-filter" type="text" placeholder="' + esc(t.filterFilesPlaceholder) + '" value="' + esc(fileFilter) + '" />'
      + '<button class="pill" data-act="cycleSortOrder" title="' + esc(t.sortTip) + '" style="padding:2px 7px;font-size:11px;flex-shrink:0">' + esc(sortLabel) + '</button>'
      + '</div>'
    : '';

  const reviewBar = state.reviewCount > 0
    ? '<div class="review-bar">'
      + '<button class="review-copy-btn' + (copiedJustNow ? ' copied' : '') + '" data-act="copyReviews">'
      + (copiedJustNow
          ? '✓ ' + esc(t.copiedFeedback)
          : esc(t.copyReviewForAI.replace('{n}', String(state.reviewCount))))
      + '</button>'
      + '<button class="icon-btn" data-act="clearReviews" title="' + esc(t.clearReviewsTip) + '">'
      + '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></button>'
      + '</div>'
    : '';

  const subRow = (targetPill || wtBtn)
    ? '<div class="sub-row">' + targetPill + wtBtn + '</div>'
    : '';

  el.innerHTML = '<div class="toolbar">'
    + '  <div class="row">'
    + '    <div class="row-left">'
    + '      <button class="mode-btn" data-act="openModeMenu">'
    + '        <span class="pill-text">' + esc(modeLabel) + '</span><span class="chev">▾</span>'
    + '      </button>'
    + '      ' + totalStats
    + '    </div>'
    + '    <div class="row-actions">'
    + '      <button class="icon-btn" data-act="openAllChanges" title="' + esc(t.openAllDiffTip) + '">'
    + '        <svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="12" y1="3" x2="12" y2="21"/><line x1="6" y1="9" x2="9" y2="9"/><line x1="15" y1="9" x2="18" y2="9"/><line x1="15" y1="13" x2="18" y2="13"/></svg>'
    + '      </button>'
    + '      <button class="icon-btn' + (showFilter || state.sortOrder !== 'path' ? ' active' : '') + '" data-act="toggleFilter" title="' + esc(t.filterTip + ' / ' + t.sortTip) + '">'
    + '        <svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>'
    + '      </button>'
    + '      <button class="icon-btn" data-act="toggleViewMode" title="' + esc(state.viewMode === 'tree' ? t.viewListTip : t.viewTreeTip) + '">'
    + (state.viewMode === 'tree'
        ? '<svg viewBox="0 0 24 24"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M3 6h5l2 2h11v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6z"/></svg>')
    + '      </button>'
    + '      <button class="icon-btn" data-act="refresh" title="' + esc(t.refreshTip) + '">'
    + '        <svg viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>'
    + '      </button>'
    + '    </div>'
    + '  </div>'
    + '  ' + subRow
    + '  ' + filterBar
    + '  ' + reviewBar
    + '</div>';
}

function renderCommitsPanelContent() {
  const t = state.i18n;
  const cq = commitQuery.trim().toLowerCase();
  const activeSet = new Set(state.mode === 'commit' ? (state.selectedCommitHashes || []) : []);
  const draftBounds = getDraftRangeBounds();

  const indexedCommits = state.recentCommits.map((c, idx) => ({ c, idx }));
  const filteredCommits = cq
    ? indexedCommits.filter(({ c }) => c.subject.toLowerCase().includes(cq) || c.shortHash.toLowerCase().includes(cq))
    : indexedCommits;

  let html = '<div class="commits-head">'
    + '<div class="commits-head-row">'
    + '<input class="search-box" id="commit-search" type="text" placeholder="' + esc(t.searchCommitPlaceholder) + '" value="' + esc(commitQuery) + '" />'
    + '<button class="range-toggle-btn' + (commitRangeMode ? ' active' : '') + '" data-act="toggleRangeMode">' + esc(t.selectRangeLabel) + '</button>'
    + '</div>'
    + (commitRangeMode ? '<div class="menu-hint">' + esc(t.commitRangeHint) + '</div>' : '')
    + '</div>'
    + '<div class="commits-scroll">';

  if (filteredCommits.length === 0) {
    html += '<div class="empty" style="padding:12px">' + esc(t.noCommits) + '</div>';
  } else {
    for (const { c, idx } of filteredCommits) {
      const checked = draftBounds ? (idx >= draftBounds.start && idx <= draftBounds.end) : false;
      const highlighted = commitRangeMode ? checked : activeSet.has(c.hash);
      html += '<div class="menu-item' + (highlighted ? ' in-range' : '') + '"'
        + (commitRangeMode ? ' data-commit-check="' + idx + '"' : ' data-commit="' + esc(c.hash) + '"')
        + ' title="' + esc(c.shortHash + ' · ' + c.subject) + '">'
        + (commitRangeMode ? '<span class="commit-cb' + (checked ? ' checked' : '') + '">' + (checked ? '✓' : '') + '</span>' : '')
        + '<span class="menu-item-left"><span class="menu-item-label">' + esc(c.subject || c.shortHash) + '</span></span>'
        + '<span class="menu-item-detail">' + (!commitRangeMode && activeSet.has(c.hash) ? '✓ ' : '') + esc(c.relativeDate || c.shortHash) + '</span>'
        + '</div>';
    }
  }
  html += '</div>';

  if (commitRangeMode) {
    const count = draftBounds ? (draftBounds.end - draftBounds.start + 1) : 0;
    html += '<div class="range-footer">'
      + '<span class="range-count">' + esc(t.rangeSelectedLabel.replace('{n}', String(count))) + '</span>'
      + '<div class="range-actions">'
      + '<button class="range-btn" data-act="cancelRange">' + esc(t.cancelLabel) + '</button>'
      + '<button class="range-btn primary" data-act="applyRange"' + (count === 0 ? ' disabled style="opacity:0.45;cursor:default"' : '') + '>' + esc(t.applyLabel) + '</button>'
      + '</div></div>';
  }
  return html;
}

function renderOverlays() {
  const el = document.getElementById('overlays');
  if (!state || !state.hasRepo) {
    el.innerHTML = '';
    return;
  }
  const t = state.i18n;
  const dropStyle = 'style="top:' + dropdownTop + 'px"';
  let html = '';

  if (openMenu === 'mode') {
    const items = [
      { id: 'uncommitted', label: t.modes.uncommitted },
      { id: 'unstaged', label: t.modes.unstaged },
      { id: 'staged', label: t.modes.staged },
      { id: 'commit', label: t.modes.commit, submenu: true },
      { id: 'branch', label: t.modes.branch },
    ];
    const modeW = window.innerWidth < 260 ? 104 : 122;
    const subLeft = modeW + 12;
    html = '<div class="dropdown-backdrop" data-act="closeMenu"></div>'
      + '<div class="dropdown mode-menu" style="top:' + dropdownTop + 'px;width:' + modeW + 'px">';
    for (const it of items) {
      const active = state.mode === it.id;
      const hoverOn = it.submenu && commitsSubmenuOpen;
      html += '<div class="menu-item' + (hoverOn ? ' in-range' : '') + '" data-mode="' + it.id + '">'
        + '<span class="menu-item-left"><span class="menu-item-label">' + esc(it.label) + '</span></span>'
        + (it.submenu
            ? '<span class="menu-item-detail">' + (active ? '✓ ' : '') + '›</span>'
            : (active ? '<span class="menu-check">✓</span>' : ''))
        + '</div>';
    }
    html += '</div>';
    if (commitsSubmenuOpen) {
      html += '<div class="dropdown side-submenu" data-submenu="commits" style="top:' + dropdownTop + 'px;left:' + subLeft + 'px">'
        + renderCommitsPanelContent()
        + '</div>';
    }
  } else if (openMenu === 'commits') {
    html = '<div class="dropdown-backdrop" data-act="closeMenu"></div>'
      + '<div class="dropdown commits-menu" ' + dropStyle + '>'
      + renderCommitsPanelContent()
      + '</div>';
  } else if (openMenu === 'base') {
    const q = baseQuery.trim().toLowerCase();
    const branches = state.baseOptions.filter(o => !q || o.label.toLowerCase().includes(q) || o.ref.toLowerCase().includes(q));
    html = '<div class="dropdown-backdrop" data-act="closeMenu"></div><div class="dropdown" ' + dropStyle + '>'
      + '<input class="search-box" id="base-search" type="text" placeholder="' + esc(t.searchBasePlaceholder) + '" value="' + esc(baseQuery) + '" />';
    if (branches.length > 0) {
      html += '<div class="menu-section">' + esc(t.sectionBranches) + '</div>';
      for (const b of branches) {
        const active = state.baseRef === b.ref;
        html += '<div class="menu-item" data-base-ref="' + esc(b.ref) + '" data-base-label="' + esc(b.label) + '">'
          + '<span class="menu-item-left"><span class="menu-item-label">' + esc(b.label) + '</span></span>'
          + (active ? '<span class="menu-check">✓</span>' : '<span class="menu-item-detail">' + esc(b.detail) + '</span>')
          + '</div>';
      }
    }
    if (q && branches.length === 0) {
      const custom = baseQuery.trim();
      html += '<div class="menu-item" data-base-ref="' + esc(custom) + '" data-base-label="' + esc(custom) + '">'
        + '<span class="menu-item-left"><span class="menu-item-label">' + esc(t.useCustomBase.replace('{ref}', custom)) + '</span></span>'
        + '</div>';
    }
    html += '</div>';
  } else if (openMenu === 'worktree') {
    html = '<div class="dropdown-backdrop" data-act="closeMenu"></div><div class="dropdown" ' + dropStyle + '>'
      + '<div class="menu-section">' + esc(t.sectionWorktrees) + '</div>';
    for (const wt of state.worktrees) {
      const showBranch = wt.branch && wt.branch !== wt.name;
      const subText = showBranch ? wt.branch + ' · ' + wt.shortPath : wt.shortPath;
      html += '<div class="menu-item" data-wt-path="' + esc(wt.path) + '" title="' + esc(wt.path) + '">'
        + '<span class="menu-item-left"><span class="menu-item-label">' + esc(wt.name) + '</span>'
        + (wt.isPrimary ? '<span class="wt-badge">' + esc(t.worktreeWorkspaceBadge) + '</span>' : '')
        + '<span class="wt-path">' + esc(subText) + '</span>'
        + '</span>'
        + (wt.active ? '<span class="menu-check">✓</span>' : '')
        + '</div>';
    }
    html += '</div>';
  }

  if (ctxMenu) {
    const left = Math.min(ctxMenu.x, Math.max(8, window.innerWidth - 160));
    const top = Math.min(ctxMenu.y, Math.max(8, window.innerHeight - 150));
    html += '<div class="dropdown-backdrop" data-act="closeMenu"></div>'
      + '<div class="ctx-menu" style="left:' + left + 'px;top:' + top + 'px">'
      + '<div class="menu-item" data-act="openDiff" data-path="' + esc(ctxMenu.path) + '"><span class="menu-item-label">' + esc(t.openDiffLabel) + '</span></div>'
      + (ctxMenu.status !== 'D'
          ? '<div class="menu-item" data-act="openFile" data-path="' + esc(ctxMenu.path) + '"><span class="menu-item-label">' + esc(t.openFileTip) + '</span></div>'
          : '')
      + '<div class="menu-sep"></div>'
      + '<div class="menu-item" data-act="copyAbsPath" data-path="' + esc(ctxMenu.path) + '"><span class="menu-item-label">' + esc(t.copyAbsPathLabel) + '</span></div>'
      + '<div class="menu-item" data-act="copyRelPath" data-path="' + esc(ctxMenu.path) + '"><span class="menu-item-label">' + esc(t.copyPathTip) + '</span></div>'
      + '</div>';
  }

  el.innerHTML = html;
}

function renderBody() {
  const el = document.getElementById('body');
  if (!state) {
    el.innerHTML = '<div class="empty">...</div>';
    return;
  }
  const t = state.i18n;
  if (!state.hasRepo) {
    el.innerHTML = '<div class="empty">' + esc(t.noRepo) + '</div>';
    return;
  }
  const displayFiles = getFilteredSortedFiles();
  if (state.error) {
    el.innerHTML = '<div class="error-box">' + esc(state.error) + '</div>';
  } else if (state.files.length === 0) {
    el.innerHTML = '<div class="empty">' + esc(state.loading ? t.loading : t.noChanges) + '</div>';
  } else if (displayFiles.length === 0) {
    el.innerHTML = '<div class="empty">' + esc(t.noMatchFilter) + '</div>';
  } else if (state.viewMode === 'tree') {
    const tree = buildTree(displayFiles);
    el.innerHTML = '<div class="file-list">' + renderTreeNodes(tree, 0) + '</div>';
  } else {
    el.innerHTML = '<div class="file-list">' + displayFiles.map(f => renderFileRow(f, 0, true)).join('') + '</div>';
  }
}

function updateActiveFile(newPath) {
  if (!state) return;
  state.activeFilePath = newPath || '';
  const body = document.getElementById('body');
  const prev = body.querySelector('.file-row.active');
  if (prev && prev.getAttribute('data-file') !== state.activeFilePath) {
    prev.classList.remove('active');
  }
  if (state.activeFilePath) {
    const rows = body.querySelectorAll('.file-row');
    for (const r of rows) {
      if (r.getAttribute('data-file') === state.activeFilePath) {
        r.classList.add('active');
        break;
      }
    }
  }
}

function renderAll() {
  renderToolbar();
  renderOverlays();
  renderBody();
}

// Single delegated click listener for high performance
document.getElementById('app').addEventListener('click', e => {
  // Checkbox click inside commit picker (hotel check-in / check-out range selection)
  const cbEl = e.target.closest('[data-commit-check]');
  if (cbEl) {
    e.stopPropagation();
    const idx = parseInt(cbEl.getAttribute('data-commit-check'), 10);
    if (!Number.isNaN(idx)) {
      if (rangeAnchorIdx === null) {
        rangeAnchorIdx = idx;
        rangeEndIdx = idx;
      } else if (rangeAnchorIdx === rangeEndIdx) {
        if (idx === rangeAnchorIdx) {
          resetRangeDraft();
        } else {
          rangeEndIdx = idx;
        }
      } else {
        rangeAnchorIdx = idx;
        rangeEndIdx = idx;
      }
      renderOverlays();
    }
    return;
  }

  const actEl = e.target.closest('[data-act]');
  if (actEl) {
    e.stopPropagation();
    const act = actEl.getAttribute('data-act');
    const p = actEl.getAttribute('data-path');
    switch (act) {
      case 'openModeMenu':
        dropdownTop = Math.round(actEl.getBoundingClientRect().bottom + 4);
        openMenu = openMenu === 'mode' ? null : 'mode';
        commitsSubmenuOpen = false;
        commitQuery = '';
        resetRangeDraft();
        renderOverlays();
        return;
      case 'openBaseMenu':
        dropdownTop = Math.round(actEl.getBoundingClientRect().bottom + 4);
        baseQuery = '';
        openMenu = openMenu === 'base' ? null : 'base';
        renderOverlays();
        document.getElementById('base-search')?.focus();
        return;
      case 'openCommitsMenu':
        dropdownTop = Math.round(actEl.getBoundingClientRect().bottom + 4);
        commitQuery = '';
        resetRangeDraft();
        openMenu = openMenu === 'commits' ? null : 'commits';
        renderOverlays();
        return;
      case 'openWorktreeMenu':
        dropdownTop = Math.round(actEl.getBoundingClientRect().bottom + 4);
        openMenu = openMenu === 'worktree' ? null : 'worktree';
        renderOverlays();
        return;
      case 'closeMenu':
        openMenu = null;
        commitsSubmenuOpen = false;
        ctxMenu = null;
        resetRangeDraft();
        renderOverlays();
        return;
      case 'toggleRangeMode':
        commitRangeMode = !commitRangeMode;
        rangeAnchorIdx = null;
        rangeEndIdx = null;
        renderOverlays();
        return;
      case 'cancelRange':
        resetRangeDraft();
        renderOverlays();
        return;
      case 'applyRange': {
        const bounds = getDraftRangeBounds();
        if (bounds && state?.recentCommits?.[bounds.start] && state?.recentCommits?.[bounds.end]) {
          const newerHash = state.recentCommits[bounds.start].hash;
          const olderHash = state.recentCommits[bounds.end].hash;
          openMenu = null;
          commitsSubmenuOpen = false;
          commitQuery = '';
          resetRangeDraft();
          renderOverlays();
          vscode.postMessage({ type: 'selectCommitRange', newerHash, olderHash });
        }
        return;
      }
      case 'toggleFilter':
        showFilter = !showFilter;
        if (!showFilter) fileFilter = '';
        renderToolbar();
        renderBody();
        if (showFilter) document.getElementById('file-filter')?.focus();
        return;
      case 'openAllChanges': vscode.postMessage({ type: 'openAllChanges' }); return;
      case 'toggleViewMode': vscode.postMessage({ type: 'toggleViewMode' }); return;
      case 'cycleSortOrder': vscode.postMessage({ type: 'cycleSortOrder' }); return;
      case 'refresh': vscode.postMessage({ type: 'refresh' }); return;
      case 'copyReviews': vscode.postMessage({ type: 'copyReviews' }); return;
      case 'clearReviews': vscode.postMessage({ type: 'clearReviews' }); return;
      case 'openDiff': ctxMenu = null; renderOverlays(); vscode.postMessage({ type: 'openDiff', dstAbsPath: p }); return;
      case 'openFile': ctxMenu = null; renderOverlays(); vscode.postMessage({ type: 'openFile', dstAbsPath: p }); return;
      case 'copyAbsPath': ctxMenu = null; renderOverlays(); vscode.postMessage({ type: 'copyAbsPath', dstAbsPath: p }); return;
      case 'copyRelPath': ctxMenu = null; renderOverlays(); vscode.postMessage({ type: 'copyRelPath', dstAbsPath: p }); return;
      case 'stageFile': vscode.postMessage({ type: 'stageFile', dstAbsPath: p }); return;
      case 'unstageFile': vscode.postMessage({ type: 'unstageFile', dstAbsPath: p }); return;
      case 'discardFile': vscode.postMessage({ type: 'discardFile', dstAbsPath: p }); return;
    }
  }

  const modeEl = e.target.closest('[data-mode]');
  if (modeEl) {
    const m = modeEl.getAttribute('data-mode');
    if (m === 'commit') {
      commitsSubmenuOpen = !commitsSubmenuOpen;
      renderOverlays();
    } else {
      openMenu = null;
      commitsSubmenuOpen = false;
      resetRangeDraft();
      renderOverlays();
      vscode.postMessage({ type: 'setMode', mode: m });
    }
    return;
  }

  const commitEl = e.target.closest('[data-commit]');
  if (commitEl) {
    openMenu = null;
    commitsSubmenuOpen = false;
    commitQuery = '';
    resetRangeDraft();
    renderOverlays();
    vscode.postMessage({
      type: 'selectCommit',
      hash: commitEl.getAttribute('data-commit'),
      extendRange: Boolean(e.shiftKey),
    });
    return;
  }

  const baseEl = e.target.closest('[data-base-ref]');
  if (baseEl) {
    openMenu = null;
    renderOverlays();
    vscode.postMessage({
      type: 'setBase',
      ref: baseEl.getAttribute('data-base-ref'),
      label: baseEl.getAttribute('data-base-label'),
    });
    return;
  }

  const wtEl = e.target.closest('[data-wt-path]');
  if (wtEl) {
    openMenu = null;
    renderOverlays();
    vscode.postMessage({ type: 'selectWorktree', path: wtEl.getAttribute('data-wt-path') });
    return;
  }

  const folderEl = e.target.closest('[data-folder]');
  if (folderEl) {
    const folder = folderEl.getAttribute('data-folder');
    if (collapsedFolders.has(folder)) collapsedFolders.delete(folder);
    else collapsedFolders.add(folder);
    renderBody();
    return;
  }

  const fileEl = e.target.closest('[data-file]');
  if (fileEl) {
    vscode.postMessage({ type: 'openDiff', dstAbsPath: fileEl.getAttribute('data-file') });
  }
});

// Delegated input & keydown listeners (targeted container updates only!)
document.getElementById('app').addEventListener('input', e => {
  if (e.target.id === 'base-search') {
    baseQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderOverlays();
    const next = document.getElementById('base-search');
    if (next) { next.focus(); next.setSelectionRange(pos, pos); }
  } else if (e.target.id === 'commit-search') {
    commitQuery = e.target.value;
    const pos = e.target.selectionStart;
    renderOverlays();
    const next = document.getElementById('commit-search');
    if (next) { next.focus(); next.setSelectionRange(pos, pos); }
  } else if (e.target.id === 'file-filter') {
    fileFilter = e.target.value;
    renderBody();
  }
});

document.getElementById('app').addEventListener('keydown', e => {
  if (e.target.id === 'base-search') {
    if (e.key === 'Enter' && baseQuery.trim()) {
      const val = baseQuery.trim();
      openMenu = null;
      renderOverlays();
      vscode.postMessage({ type: 'setBase', ref: val, label: val });
    } else if (e.key === 'Escape') {
      openMenu = null;
      renderOverlays();
    }
  } else if (e.target.id === 'commit-search' && e.key === 'Escape') {
    openMenu = null;
    commitsSubmenuOpen = false;
    commitQuery = '';
    resetRangeDraft();
    renderOverlays();
  } else if (e.target.id === 'file-filter' && e.key === 'Escape') {
    showFilter = false;
    fileFilter = '';
    renderToolbar();
    renderBody();
  }
});

// Codex-style hover over "Committed" -> open side popover without blocking "Branch" below
document.getElementById('app').addEventListener('mouseover', e => {
  if (openMenu !== 'mode') return;
  const overCommitRow = e.target.closest('[data-mode="commit"]');
  const overSubmenu = e.target.closest('[data-submenu="commits"]');
  if (overCommitRow || overSubmenu) {
    if (submenuTimer) { clearTimeout(submenuTimer); submenuTimer = null; }
    if (!commitsSubmenuOpen) {
      submenuTimer = setTimeout(() => {
        if (openMenu === 'mode' && !commitsSubmenuOpen) {
          commitsSubmenuOpen = true;
          renderOverlays();
        }
      }, 75);
    }
    return;
  }
  const overOtherMode = e.target.closest('[data-mode]');
  if (overOtherMode && commitsSubmenuOpen) {
    if (submenuTimer) { clearTimeout(submenuTimer); submenuTimer = null; }
    submenuTimer = setTimeout(() => {
      if (openMenu === 'mode' && commitsSubmenuOpen) {
        commitsSubmenuOpen = false;
        commitQuery = '';
        resetRangeDraft();
        renderOverlays();
      }
    }, 120);
  }
});

// Auto-dismiss popups/menus when focus leaves the sidebar or Escape is pressed
function dismissOverlays() {
  if (submenuTimer) { clearTimeout(submenuTimer); submenuTimer = null; }
  if (openMenu || ctxMenu) {
    openMenu = null;
    commitsSubmenuOpen = false;
    ctxMenu = null;
    commitQuery = '';
    baseQuery = '';
    resetRangeDraft();
    renderOverlays();
  }
}
window.addEventListener('blur', dismissOverlays);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) dismissOverlays();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && (openMenu || ctxMenu)) {
    dismissOverlays();
  }
});

// Native-like right-click context menu on file rows
document.getElementById('app').addEventListener('contextmenu', e => {
  const fileEl = e.target.closest('[data-file]');
  if (!fileEl) return;
  e.preventDefault();
  const dstPath = fileEl.getAttribute('data-file');
  const fileObj = state?.files?.find(f => f.dstAbsPath === dstPath);
  openMenu = null;
  commitsSubmenuOpen = false;
  ctxMenu = { x: e.clientX, y: e.clientY, path: dstPath, status: fileObj?.status || 'M' };
  renderOverlays();
});

window.addEventListener('message', event => {
  if (event.data?.type === 'state') {
    state = event.data.payload;
    renderAll();
  } else if (event.data?.type === 'activeFile') {
    updateActiveFile(event.data.path);
  } else if (event.data?.type === 'reviewsCopied') {
    copiedJustNow = true;
    renderToolbar();
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => { copiedJustNow = false; renderToolbar(); }, 1800);
  }
});

vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
    }

    dispose(): void {
        this.repoWatcher?.dispose();
        this.disposables.forEach(d => d.dispose());
    }
}
