import * as path from 'path';
import {
    comments, CommentController, CommentThread, Comment, CommentMode,
    CommentReply, CommentThreadCollapsibleState, Disposable, EventEmitter,
    MarkdownString, Range, TextDocument, Uri, env, workspace
} from 'vscode';
import { getStrings } from './i18n';

interface StoredNote {
    id: string;
    thread: CommentThread;
    comment: ReviewComment;
    uri: Uri;
    range: Range;
    body: string;
    codeSnippet: string;
    langId: string;
}

export class ReviewComment implements Comment {
    mode = CommentMode.Preview;
    author = { name: 'Review' };
    contextValue = 'bdvReviewComment';
    savedBody: string;

    constructor(
        public readonly id: string,
        body: string,
        public readonly parent: CommentThread,
    ) {
        this.savedBody = body;
        this.body = new MarkdownString(body);
    }

    body: string | MarkdownString;
}

const EXT_TO_LANG: Record<string, string> = {
    '.c': 'c', '.h': 'cpp', '.cc': 'cpp', '.cpp': 'cpp', '.cxx': 'cpp', '.hpp': 'cpp',
    '.ts': 'ts', '.tsx': 'tsx', '.js': 'js', '.jsx': 'jsx',
    '.py': 'python', '.go': 'go', '.rs': 'rust', '.java': 'java',
    '.json': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.sh': 'bash',
    '.md': 'markdown', '.sql': 'sql', '.proto': 'protobuf', '.cmake': 'cmake',
};

function dedentSnippet(code: string): string {
    const lines = code.split('\n');
    const nonEmpty = lines.filter(l => l.trim().length > 0);
    if (nonEmpty.length === 0) {
        return '';
    }
    const minIndent = Math.min(...nonEmpty.map(l => l.match(/^[ \t]*/)?.[0].length ?? 0));
    return lines.map(l => l.slice(minIndent)).join('\n').trimEnd();
}
function guessLang(fsPath: string, docLangId?: string): string {
    const ext = path.extname(fsPath).toLowerCase();
    if (EXT_TO_LANG[ext]) {
        return EXT_TO_LANG[ext];
    }
    return docLangId && docLangId !== 'plaintext' ? docLangId : '';
}

/**
 * Native VS Code CommentController for writing inline review notes inside any
 * Diff/Text editor and exporting all notes as clean Markdown for AI agents.
 */
export class ReviewCommentManager implements Disposable {
    private readonly controller: CommentController;
    private readonly notes = new Map<string, StoredNote>();
    private readonly _onDidChangeCount = new EventEmitter<number>();
    readonly onDidChangeCount = this._onDidChangeCount.event;
    private nextId = 1;

    constructor(private readonly getRepoRoot: () => string) {
        const s = getStrings();
        this.controller = comments.createCommentController('betterGitDiff.review', 'Better Git Diff Review');
        this.controller.options = {
            prompt: s.reviewPlaceholder,
            placeHolder: s.reviewPlaceholder,
        };
        this.controller.commentingRangeProvider = {
            provideCommentingRanges(document: TextDocument) {
                if (document.uri.scheme !== 'file' && document.uri.scheme !== 'git') {
                    return [];
                }
                return [new Range(0, 0, Math.max(0, document.lineCount - 1), 0)];
            }
        };
    }

    get count(): number {
        return this.notes.size;
    }

    private formatRelPath(fsPath: string): string {
        const repoRoot = this.getRepoRoot();
        if (repoRoot && fsPath.startsWith(repoRoot)) {
            return path.relative(repoRoot, fsPath).split(path.sep).join('/');
        }
        return path.basename(fsPath);
    }

    async addNote(reply: CommentReply): Promise<void> {
        const text = reply.text.trim();
        if (!text) {
            return;
        }
        const thread = reply.thread;
        const range = thread.range ?? new Range(0, 0, 0, 0);
        const startLine = range.start.line + 1;
        const endLine = range.end.line + 1;
        const lineTag = startLine === endLine ? `L${startLine}` : `L${startLine}-L${endLine}`;
        const relPath = this.formatRelPath(thread.uri.fsPath);

        const id = `note-${this.nextId++}`;
        const noteComment = new ReviewComment(id, text, thread);
        thread.label = `${relPath}:${lineTag}`;
        thread.comments = [...thread.comments, noteComment];
        thread.collapsibleState = CommentThreadCollapsibleState.Expanded;
        thread.canReply = false;
        thread.contextValue = 'bdvReviewThread';

        let codeSnippet = '';
        let langId = '';
        try {
            const doc = await workspace.openTextDocument(thread.uri);
            langId = guessLang(thread.uri.fsPath, doc.languageId);
            const start = Math.max(0, range.start.line);
            const end = Math.min(doc.lineCount - 1, range.end.line);
            const lines: string[] = [];
            for (let i = start; i <= end; i++) {
                lines.push(doc.lineAt(i).text);
            }
            codeSnippet = lines.join('\n').trimEnd();
        } catch {
            langId = guessLang(thread.uri.fsPath);
        }

        this.notes.set(id, {
            id,
            thread,
            comment: noteComment,
            uri: thread.uri,
            range,
            body: text,
            codeSnippet,
            langId,
        });
        this._onDidChangeCount.fire(this.notes.size);
    }

    editNote(comment: ReviewComment): void {
        if (!comment.parent) {
            return;
        }
        comment.body = comment.savedBody;
        comment.mode = CommentMode.Editing;
        comment.parent.comments = [...comment.parent.comments];
    }

    saveEdit(comment: ReviewComment): void {
        if (!comment.parent) {
            return;
        }
        const text = (typeof comment.body === 'string' ? comment.body : comment.body.value).trim();
        if (text) {
            comment.savedBody = text;
            comment.body = new MarkdownString(text);
            const stored = this.notes.get(comment.id);
            if (stored) {
                stored.body = text;
            }
        } else {
            comment.body = new MarkdownString(comment.savedBody);
        }
        comment.mode = CommentMode.Preview;
        comment.parent.comments = [...comment.parent.comments];
    }

    cancelEdit(comment: ReviewComment): void {
        if (!comment.parent) {
            return;
        }
        comment.body = new MarkdownString(comment.savedBody);
        comment.mode = CommentMode.Preview;
        comment.parent.comments = [...comment.parent.comments];
    }

    deleteThread(thread: CommentThread): void {
        for (const [id, note] of this.notes.entries()) {
            if (note.thread === thread) {
                this.notes.delete(id);
            }
        }
        thread.dispose();
        this._onDidChangeCount.fire(this.notes.size);
    }

    clearAll(): void {
        for (const note of this.notes.values()) {
            note.thread.dispose();
        }
        this.notes.clear();
        this._onDidChangeCount.fire(0);
    }

    /**
     * Copies all inline review notes as numbered, AI-ready Markdown items.
     */
    async copyForAI(): Promise<boolean> {
        if (this.notes.size === 0) {
            return false;
        }

        const sorted = Array.from(this.notes.values()).sort((a, b) => {
            const pathCmp = this.formatRelPath(a.uri.fsPath).localeCompare(this.formatRelPath(b.uri.fsPath));
            return pathCmp !== 0 ? pathCmp : a.range.start.line - b.range.start.line;
        });

        const blocks: string[] = [];
        sorted.forEach((note, idx) => {
            const relPath = this.formatRelPath(note.uri.fsPath);
            const sLine = note.range.start.line + 1;
            const eLine = note.range.end.line + 1;
            const lineRef = sLine === eLine ? `L${sLine}` : `L${sLine}-L${eLine}`;

            const parts: string[] = [`${idx + 1}. \`${relPath}:${lineRef}\``];
            if (note.codeSnippet && note.codeSnippet.trim().length > 0) {
                const cleaned = dedentSnippet(note.codeSnippet);
                const snippet = cleaned.length > 360 ? cleaned.slice(0, 360) + '\n...' : cleaned;
                parts.push(`\`\`\`${note.langId}\n${snippet}\n\`\`\``);
            }
            parts.push(`Comment: ${note.body}`);
            blocks.push(parts.join('\n'));
        });

        await env.clipboard.writeText(blocks.join('\n\n') + '\n');
        return true;
    }

    dispose(): void {
        this.clearAll();
        this._onDidChangeCount.dispose();
        this.controller.dispose();
    }
}
