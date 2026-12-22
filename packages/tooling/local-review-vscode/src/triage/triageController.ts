import * as vscode from 'vscode';
import { StorageService } from '../storage/storageService';
import { ReviewCommentController } from '../comments/commentController';
import { ApplyRequest, ReviewThread, ThreadStage } from '../types';
import { isOwnAuthor } from '../identity';
import { stageOf, stageTag } from '../stage';
import { stackQueue } from '../stack';

export interface StepSource {
    root: vscode.Uri;
    title?: string;
    storageService: StorageService;
    commentController: ReviewCommentController;
}

interface ActionItem extends vscode.QuickPickItem {
    stage?: ThreadStage;
    request?: ApplyRequest;
    reply?: boolean;
}

async function revealThread(thread: ReviewThread, workspaceUri: vscode.Uri): Promise<void> {
    const fileUri = vscode.Uri.joinPath(workspaceUri, thread.filePath);
    const pos = new vscode.Position(thread.startLine, 0);
    try {
        await vscode.window.showTextDocument(fileUri, {
            selection: new vscode.Range(pos, pos),
            preview: true,
            preserveFocus: true,
        });
    } catch {
    }
}

export async function runStepThrough(
    sources: StepSource[],
    refreshViews: () => void,
    ownUser: string,
): Promise<void> {
    const queue = stackQueue(sources.map(s =>
        (s.storageService.loadComments()?.threads ?? []).filter(t => stageOf(t) === 'todo')))
        .map(q => ({ source: sources[q.section], threadId: q.thread.id }));

    if (queue.length === 0) {
        vscode.window.showInformationMessage('Nothing to do 🎉');
        return;
    }

    const total = queue.length;

    for (let i = 0; i < total; i++) {
        const { source, threadId } = queue[i];
        const { storageService, commentController } = source;
        const thread = storageService.loadComments()?.threads.find(t => t.id === threadId);
        if (!thread || stageOf(thread) !== 'todo') { continue; }

        let done = false;
        while (!done) {
            await revealThread(thread, source.root);

            const author = thread.comments[0]?.author ?? 'reviewer';
            const who = isOwnAuthor(author, ownUser) ? 'you' : author;
            const base = thread.filePath.substring(thread.filePath.lastIndexOf('/') + 1);
            const bodyPreview = (thread.comments[thread.comments.length - 1]?.body ?? '')
                .replace(/\s+/g, ' ').trim().slice(0, 120);

            const items: ActionItem[] = [
                {
                    label: '$(rocket) Apply & close',
                    description: 'Claude makes the change, then closes the thread',
                    detail: bodyPreview,
                    stage: 'claude',
                    request: 'apply-close',
                },
                {
                    label: '$(tools) Apply',
                    description: 'Claude makes the change, then sends it back to you',
                    stage: 'claude',
                    request: 'apply',
                },
                {
                    label: '$(comment) Reply…',
                    description: 'tell Claude what you want; it answers on the next /address-review',
                    reply: true,
                },
                {
                    label: '$(watch) Later',
                    description: 'set aside until the next /address-review',
                    stage: 'later',
                },
                {
                    label: '$(trash) Discard',
                    description: 'nothing more happens with it',
                    stage: 'closed',
                },
            ];

            const picked = await vscode.window.showQuickPick(items, {
                placeHolder: [source.title, `${base}:${thread.startLine + 1}`, who, stageTag(thread), `${i + 1}/${total}`]
                    .filter(Boolean)
                    .join(' · '),
                ignoreFocusOut: true,
            });

            if (!picked) { return; }

            if (picked.reply) {
                const text = await vscode.window.showInputBox({
                    prompt: 'Reply',
                    placeHolder: 'e.g. apply this, but use camelCase',
                    ignoreFocusOut: true,
                });
                if (text && text.trim()) {
                    commentController.replyToThreadById(threadId, text.trim());
                    done = true;
                }
            } else if (picked.stage) {
                commentController.moveThreadById(threadId, picked.stage, picked.request);
                done = true;
            }
            refreshViews();
        }
    }
}
