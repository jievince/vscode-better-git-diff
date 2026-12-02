import { ExtensionContext, window, Disposable, commands, extensions, CommentReply, CommentThread } from 'vscode';

import { NAMESPACE } from './constants';
import { DiffWebviewProvider } from './diffWebviewProvider';
import { ReviewCommentManager, ReviewComment } from './reviewComments';
import { createGit } from './gitHelper';
import { toDisposable } from './git/util';
import { GitExtension } from './typings/git';

export async function activate(context: ExtensionContext) {
    const disposables: Disposable[] = [];
    context.subscriptions.push(new Disposable(() => Disposable.from(...disposables).dispose()));

    const outputChannel = window.createOutputChannel('Better Git Diff');
    disposables.push(outputChannel);

    const gitExt = extensions.getExtension<GitExtension>('vscode.git')!.exports;
    const gitApi = gitExt.getAPI(1);

    let diffProvider: DiffWebviewProvider | undefined;
    const reviewManager = new ReviewCommentManager(() => diffProvider?.getActiveRepoRoot() || '');
    disposables.push(reviewManager);

    disposables.push(
        commands.registerCommand(NAMESPACE + '.refresh', () => diffProvider?.refresh()),
        commands.registerCommand(NAMESPACE + '.openAllChanges', () => diffProvider?.openAllChanges()),
        commands.registerCommand(NAMESPACE + '.review.addNote', (reply: CommentReply) => reviewManager.addNote(reply)),
        commands.registerCommand(NAMESPACE + '.review.editNote', (comment: ReviewComment) => reviewManager.editNote(comment)),
        commands.registerCommand(NAMESPACE + '.review.saveEdit', (comment: ReviewComment) => reviewManager.saveEdit(comment)),
        commands.registerCommand(NAMESPACE + '.review.cancelEdit', (comment: ReviewComment) => reviewManager.cancelEdit(comment)),
        commands.registerCommand(NAMESPACE + '.review.deleteThread', (thread: CommentThread) => reviewManager.deleteThread(thread)),
        commands.registerCommand(NAMESPACE + '.review.copyForAI', () => reviewManager.copyForAI()),
        commands.registerCommand(NAMESPACE + '.review.clearAll', () => reviewManager.clearAll()),
    );

    try {
        const git = await createGit(gitApi, outputChannel);
        const onOutput = (str: string) => outputChannel.append(str);
        git.onOutput.addListener('log', onOutput);
        disposables.push(toDisposable(() => git.onOutput.removeListener('log', onOutput)));

        diffProvider = new DiffWebviewProvider(git, gitApi, outputChannel, context.globalState, reviewManager, context.extensionPath);
        disposables.push(
            diffProvider,
            window.registerWebviewViewProvider(NAMESPACE + '.panel', diffProvider, {
                webviewOptions: { retainContextWhenHidden: true },
            }),
        );
    } catch (error: any) {
        outputChannel.appendLine(`Initializing Better Git Diff failed: ${error?.message || error}`);
        window.showErrorMessage(`Initializing Better Git Diff failed: ${error?.message || error}`);
    }
}
