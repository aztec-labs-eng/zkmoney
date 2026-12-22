import * as vscode from 'vscode';
import { relativeToRoot } from '../reviewRoot';
import { StorageService } from '../storage/storageService';
import { ApplyRequest, ReviewThread, ReviewComment, ThreadStage } from '../types';
import { GitService } from '../git/gitService';
import { getAvatarUri } from './avatars';
import { isOwnAuthor } from '../identity';
import { moveThread, stageOf, stageTag, STAGE_LABEL } from '../stage';
import * as os from 'os';

interface ThreadData {
    threadId: string;
    filePath: string;
}

export function createReviewController(
    rangesFor: (document: vscode.TextDocument) => vscode.Range[]
): vscode.CommentController {
    const controller = vscode.comments.createCommentController(
        'localPrReview',
        'Local Review'
    );

    controller.options = {
        prompt: 'Leave a comment',
        placeHolder: 'Leave a comment',
    };
    controller.commentingRangeProvider = {
        provideCommentingRanges: rangesFor,
    };
    return controller;
}

export class ReviewCommentController {
    private threads = new Map<string, vscode.CommentThread>();
    private detachedIds = new Set<string>();
    private gitService: GitService | undefined;
    private reviewableFiles = new Set<string>();
    private readonly ownUser = os.userInfo().username;

    constructor(
        private storageService: StorageService,
        private avatarDir: vscode.Uri,
        private controller: vscode.CommentController,
        private root: vscode.Uri
    ) {}

    commentingRanges(document: vscode.TextDocument): vscode.Range[] {
        if (document.uri.scheme === 'git-local-review') {
            const lastLine = Math.max(document.lineCount - 1, 100000);
            return [new vscode.Range(0, 0, lastLine, 0)];
        }
        if (document.uri.scheme === 'git') {
            const relativePath = gitUriToRelPath(this.root, document.uri);
            if (relativePath && (this.reviewableFiles.has(relativePath) || this.hasThreadsForFile(relativePath))) {
                const lastLine = Math.max(document.lineCount - 1, 100000);
                return [new vscode.Range(0, 0, lastLine, 0)];
            }
        }
        if (document.uri.scheme === 'file') {
            const relativePath = relativeToRoot(this.root, document.uri);
            if (this.reviewableFiles.has(relativePath) || this.hasThreadsForFile(relativePath)) {
                const lastLine = Math.max(document.lineCount - 1, 0);
                return [new vscode.Range(0, 0, lastLine, 0)];
            }
        }
        return [];
    }

    setReviewableFiles(filePaths: string[]): void {
        this.reviewableFiles.clear();
        for (const p of filePaths) {
            this.reviewableFiles.add(p);
        }
    }

    private hasThreadsForFile(relativePath: string): boolean {
        for (const thread of this.threads.values()) {
            const data = (thread as any).__threadData as ThreadData | undefined;
            if (data && data.filePath === relativePath) {
                return true;
            }
        }
        return false;
    }

    async placeThreadsInDiff(left: vscode.Uri, right: vscode.Uri, filePath: string): Promise<void> {
        const comments = this.storageService.loadComments();
        if (!comments) { return; }

        const placed = new Set<string>();
        if (right.scheme === 'file') {
            for (const t of comments.threads) {
                if (t.filePath === filePath && this.threads.has(t.id)) { placed.add(t.id); }
            }
        } else {
            await this.placeThreadsOnPane(right, filePath, placed);
        }
        await this.placeThreadsOnPane(left, filePath, placed);
    }

    private async placeThreadsOnPane(uri: vscode.Uri, filePath: string, placed: Set<string>): Promise<void> {
        const comments = this.storageService.loadComments();
        if (!comments) { return; }
        let doc: vscode.TextDocument;
        try {
            doc = await vscode.workspace.openTextDocument(uri);
        } catch {
            return;
        }
        const text = doc.getText();

        for (const t of comments.threads) {
            if (t.filePath !== filePath || placed.has(t.id) || !t.anchor) { continue; }
            const code = placementCode(t.anchor);
            const loc = findBlockLine(text, code);
            if (loc < 0) { continue; }
            const span = normalizeCode(code).split('\n').length;
            const range = new vscode.Range(loc, 0, loc + span - 1, 0);
            const dKey = `${t.id}::${uri.toString()}`;
            const existing = this.threads.get(dKey);
            if (existing) {
                if (!existing.range?.isEqual(range)) { existing.range = range; }
            } else {
                this.createVscodeThread(uri, t, dKey, range);
            }
            placed.add(t.id);
        }
    }

    private disposeWorkingInstance(threadId: string): void {
        const inst = this.threads.get(threadId);
        if (inst && inst.uri.scheme === 'file') {
            inst.dispose();
            this.threads.delete(threadId);
        }
    }

    private placeWorkingInstance(thread: ReviewThread, fileUri: vscode.Uri, range: vscode.Range): void {
        const existing = this.threads.get(thread.id);
        if (existing && existing.uri.scheme === 'file') {
            if (!existing.range?.isEqual(range)) { existing.range = range; }
        } else {
            this.createVscodeThread(fileUri, thread, thread.id, range);
        }
    }

    async revealBeforeAnchor(anchorCode: string): Promise<boolean> {
        for (const ed of vscode.window.visibleTextEditors) {
            const scheme = ed.document.uri.scheme;
            if (scheme !== 'git' && scheme !== 'git-local-review') { continue; }
            const line = findBlockLine(ed.document.getText(), anchorCode);
            if (line < 0) { continue; }
            const pos = new vscode.Position(line, 0);
            ed.selection = new vscode.Selection(pos, pos);
            ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
            return true;
        }
        return false;
    }

    private isOwn(author: string): boolean {
        return isOwnAuthor(author, this.ownUser);
    }

    refreshThreadComments(): void {
        const comments = this.storageService.loadComments();
        const byId = new Map((comments?.threads ?? []).map(t => [t.id, t]));

        for (const [key, thread] of [...this.threads]) {
            const data = (thread as any).__threadData as ThreadData | undefined;
            const stored = data ? byId.get(data.threadId) : undefined;
            if (!stored) {
                thread.dispose();
                this.threads.delete(key);
                continue;
            }
            if (stored.onWorkingTree === false && thread.uri.scheme === 'file') {
                thread.dispose();
                this.threads.delete(key);
                continue;
            }
            const sig = this.renderSignature(stored);
            if ((thread as any).__renderSig === sig) { continue; }
            (thread as any).__renderSig = sig;
            thread.comments = this.renderComments(stored);
            this.styleThread(thread, stored);
        }

        for (const t of comments?.threads ?? []) {
            if (t.onWorkingTree !== false && !this.detachedIds.has(t.id)
                && !this.threads.has(t.id)) {
                this.createVscodeThread(vscode.Uri.joinPath(this.root, t.filePath), t, t.id);
            }
        }
    }

    async recomputeOutdated(): Promise<void> {
        const comments = this.storageService.loadComments();
        if (!comments) {
            this.storageService.outdatedThreadIds = new Set();
            this.detachedIds = new Set();
            return;
        }

        const byFile = new Map<string, ReviewThread[]>();
        for (const t of comments.threads) {
            if (!byFile.has(t.filePath)) { byFile.set(t.filePath, []); }
            byFile.get(t.filePath)!.push(t);
        }

        const outdated = new Set<string>();
        const detached = new Set<string>();
        let migrated = false;
        for (const [filePath, threads] of byFile) {
            const fileUri = vscode.Uri.joinPath(this.root, filePath);
            let doc: vscode.TextDocument | undefined;
            try {
                doc = await vscode.workspace.openTextDocument(fileUri);
            } catch { }
            const text = doc ? doc.getText() : undefined;
            for (const t of threads) {
                if (t.applied) { outdated.add(t.id); }
                if (!t.anchor) { continue; }
                if (t.onWorkingTree === false && !t.autoBefore) { continue; }
                if (t.autoBefore || t.onWorkingTree === false) {
                    delete t.autoBefore;
                    t.onWorkingTree = true;
                    migrated = true;
                }
                const code = placementCode(t.anchor);
                const span = normalizeCode(code).split('\n').length;
                const loc = text !== undefined ? findBlockLine(text, code) : -1;
                if (loc < 0 && text !== undefined) {
                    const fuzzy = findBlockLineFuzzy(text, code);
                    if (fuzzy >= 0) {
                        outdated.add(t.id);
                        this.placeWorkingInstance(t, fileUri, new vscode.Range(fuzzy, 0, fuzzy + span - 1, 0));
                        continue;
                    }
                }
                if (loc < 0) {
                    outdated.add(t.id);
                    detached.add(t.id);
                    this.disposeWorkingInstance(t.id);
                } else {
                    this.placeWorkingInstance(t, fileUri, new vscode.Range(loc, 0, loc + span - 1, 0));
                }
            }
        }

        this.storageService.outdatedThreadIds = outdated;
        this.detachedIds = detached;
        if (migrated) { this.storageService.saveComments(comments); }
        this.refreshThreadComments();
    }

    private renderComments(stored: ReviewThread): vscode.Comment[] {
        const out: vscode.Comment[] = [];
        if (this.storageService.outdatedThreadIds.has(stored.id) && stored.anchor) {
            out.push(this.makeSnapshotComment(stored));
        }
        out.push(...stored.comments.map(c => this.toVscodeComment(c)));
        return out;
    }

    private renderSignature(stored: ReviewThread): string {
        const outdated = this.storageService.outdatedThreadIds.has(stored.id);
        return JSON.stringify({
            sg: stageOf(stored),
            rq: stored.request,
            ap: stored.applied,
            ow: stored.onWorkingTree,
            od: outdated,
            an: outdated ? [stored.anchor?.code, stored.startLine, stored.endLine] : null,
            cs: stored.comments.map(c => [c.id, c.body, c.author, c.timestamp]),
        });
    }

    private makeSnapshotComment(stored: ReviewThread): vscode.Comment {
        const code = stored.anchor?.code ?? '';
        const s = stored.startLine + 1;
        const e = stored.endLine + 1;
        const where = stored.anchor?.movedTo !== undefined ? '' : s === e ? ` · line ${s}` : ` · lines ${s}–${e}`;
        const body = new vscode.MarkdownString();
        body.appendMarkdown(`$(history) *Code at the time of this comment${where}*\n\n`);
        body.appendCodeblock(code, langFromPath(stored.filePath));
        body.supportThemeIcons = true;
        return {
            body,
            author: {
                name: 'Local Review',
                iconPath: getAvatarUri(this.avatarDir, 'Local Review'),
            },
            mode: vscode.CommentMode.Preview,
            contextValue: 'snapshot',
            timestamp: new Date(stored.comments[0]?.timestamp ?? new Date().toISOString()),
            label: 'when commented',
        };
    }

    private rangeText(doc: vscode.TextDocument, startLine: number, endLine: number): string {
        const last = Math.max(0, doc.lineCount - 1);
        const s = Math.max(0, Math.min(startLine, last));
        const e = Math.max(s, Math.min(endLine, last));
        return doc.getText(new vscode.Range(s, 0, e, doc.lineAt(e).text.length));
    }

    async loadAllThreads(gitService?: GitService, sourceBranch?: string, targetBranch?: string): Promise<void> {
        this.clearAllThreads();

        if (gitService) {
            this.gitService = gitService;
        }

        const comments = this.storageService.loadComments();
        if (!comments || comments.threads.length === 0) { return; }

        const gs = this.gitService;
        if (!gs || !sourceBranch || !targetBranch) {
            const src = sourceBranch || comments.sourceBranch;
            const tgt = targetBranch || comments.targetBranch;
            if (!src || !tgt) { return; }
            await this.loadAllThreadsForBranches(comments.threads, src, tgt, gs);
            return;
        }

        await this.loadAllThreadsForBranches(comments.threads, sourceBranch, targetBranch, gs);
    }

    private async loadAllThreadsForBranches(
        threads: ReviewThread[],
        sourceBranch: string,
        targetBranch: string,
        gitService?: GitService
    ): Promise<void> {
        const fileThreads = new Map<string, ReviewThread[]>();
        for (const thread of threads) {
            if (!fileThreads.has(thread.filePath)) {
                fileThreads.set(thread.filePath, []);
            }
            fileThreads.get(thread.filePath)!.push(thread);
        }

        for (const [filePath, fileSpecificThreads] of fileThreads) {
            const fileUri = vscode.Uri.joinPath(this.root, filePath);

            for (const thread of fileSpecificThreads) {
                if (thread.onWorkingTree !== false && !this.threads.has(thread.id)) {
                    this.createVscodeThread(fileUri, thread, thread.id);
                }
            }
        }
    }

    createThread(
        uri: vscode.Uri,
        range: vscode.Range,
        text: string,
        filePath: string,
        existingThread?: vscode.CommentThread
    ): void {
        const author = os.userInfo().username;
        const savedThread = this.storageService.addThread(
            filePath,
            range.start.line,
            range.end.line,
            text,
            author,
            uri.scheme === 'file'
        );

        const doc = vscode.workspace.textDocuments.find(d => d.uri.toString() === uri.toString());
        if (doc) {
            const code = this.rangeText(doc, range.start.line, range.end.line);
            this.storageService.setAnchor(savedThread.id, { code });
            savedThread.anchor = { code };
        }

        if (uri.scheme !== 'file') {
            if (existingThread) {
                this.populateThread(existingThread, savedThread, `${savedThread.id}::${uri.toString()}`);
            } else {
                this.createVscodeThread(uri, savedThread, `${savedThread.id}::${uri.toString()}`);
            }
            const fileUri = vscode.Uri.joinPath(this.root, filePath);
            this.createVscodeThread(fileUri, savedThread, savedThread.id);
        } else {
            if (existingThread) {
                this.populateThread(existingThread, savedThread, savedThread.id);
            } else {
                this.createVscodeThread(uri, savedThread, savedThread.id);
            }
        }
    }

    private populateThread(thread: vscode.CommentThread, savedThread: ReviewThread, key: string): void {
        thread.comments = this.renderComments(savedThread);
        thread.canReply = true;
        this.styleThread(thread, savedThread);
        (thread as any).__renderSig = this.renderSignature(savedThread);

        (thread as any).__threadData = {
            threadId: savedThread.id,
            filePath: savedThread.filePath,
        } satisfies ThreadData;

        this.threads.set(key, thread);
    }

    private styleThread(thread: vscode.CommentThread, stored: ReviewThread): void {
        const stage = stageOf(stored);
        const closed = stage === 'closed';
        const outdated = this.storageService.outdatedThreadIds.has(stored.id);

        const desiredState = closed
            ? vscode.CommentThreadState.Resolved
            : vscode.CommentThreadState.Unresolved;
        if (thread.state !== desiredState) { thread.state = desiredState; }
        const desiredCollapse = stage === 'todo'
            ? vscode.CommentThreadCollapsibleState.Expanded
            : vscode.CommentThreadCollapsibleState.Collapsed;
        if (thread.collapsibleState !== desiredCollapse) { thread.collapsibleState = desiredCollapse; }
        if (thread.canReply !== !closed) { thread.canReply = !closed; }
        thread.label = [STAGE_LABEL[stage], stageTag(stored), outdated ? 'outdated' : '']
            .filter(Boolean)
            .join(' · ');

        thread.contextValue = stage === 'claude' && stored.request
            ? `${stage}.${stored.request}`
            : stage;
    }

    private restyleAll(threadId: string): void {
        const comments = this.storageService.loadComments();
        const stored = comments?.threads.find(t => t.id === threadId);
        if (!stored) { return; }
        for (const t of this.threads.values()) {
            const d = (t as any).__threadData as ThreadData | undefined;
            if (d?.threadId === threadId) { this.styleThread(t, stored); }
        }
    }

    private createVscodeThread(uri: vscode.Uri, savedThread: ReviewThread, key?: string, rangeOverride?: vscode.Range): void {
        const threadKey = key || savedThread.id;
        const range = rangeOverride ?? new vscode.Range(savedThread.startLine, 0, savedThread.endLine, 0);
        const thread = this.controller.createCommentThread(uri, range, []);

        thread.comments = this.renderComments(savedThread);
        thread.canReply = true;
        this.styleThread(thread, savedThread);
        (thread as any).__renderSig = this.renderSignature(savedThread);

        (thread as any).__threadData = {
            threadId: savedThread.id,
            filePath: savedThread.filePath,
        } satisfies ThreadData;

        this.threads.set(threadKey, thread);
    }

    private toVscodeComment(comment: ReviewComment): vscode.Comment {
        const displayName = this.isOwn(comment.author) ? 'You' : comment.author;
        const vscodeComment: vscode.Comment = {
            body: new vscode.MarkdownString(comment.body),
            author: {
                name: displayName,
                iconPath: getAvatarUri(this.avatarDir, displayName),
            },
            mode: vscode.CommentMode.Preview,
            contextValue: this.isOwn(comment.author) ? 'canEdit' : undefined,
            timestamp: new Date(comment.timestamp),
            label: this.authorLabel(comment.author),
        };
        (vscodeComment as any).__id = comment.id;
        return vscodeComment;
    }

    startEdit(comment: vscode.Comment): void {
        const thread = this.findThreadForComment(comment);
        if (!thread) { return; }
        (comment as any).mode = vscode.CommentMode.Editing;
        thread.comments = [...thread.comments];
    }

    saveEdit(comment: vscode.Comment): void {
        const thread = this.findThreadForComment(comment);
        if (!thread) { return; }
        const data = (thread as any).__threadData as ThreadData | undefined;
        const storageId = (comment as any).__id as string | undefined;
        const newBody = typeof comment.body === 'string'
            ? comment.body
            : comment.body.value;
        if (data && storageId) {
            this.storageService.editComment(data.threadId, storageId, newBody);
        }
        (comment as any).body = new vscode.MarkdownString(newBody);
        (comment as any).mode = vscode.CommentMode.Preview;
        thread.comments = [...thread.comments];
    }

    cancelEdit(comment: vscode.Comment): void {
        const thread = this.findThreadForComment(comment);
        if (!thread) { return; }
        const data = (thread as any).__threadData as ThreadData | undefined;
        const storageId = (comment as any).__id as string | undefined;
        if (data && storageId) {
            const stored = this.storageService.loadComments()
                ?.threads.find(t => t.id === data.threadId)
                ?.comments.find(c => c.id === storageId);
            if (stored) {
                (comment as any).body = new vscode.MarkdownString(stored.body);
            }
        }
        (comment as any).mode = vscode.CommentMode.Preview;
        thread.comments = [...thread.comments];
    }

    private authorLabel(author: string): string | undefined {
        if (author === 'team' || author === 'codex' || author === 'learnings' || author === 'claude'
            || author === 'guidelines' || author === 'scope') {
            return 'AI';
        }
        return undefined;
    }

    owns(thread: vscode.CommentThread): boolean {
        return [...this.threads.values()].includes(thread);
    }

    threadIdOf(thread: vscode.CommentThread): string | undefined {
        return ((thread as any).__threadData as ThreadData | undefined)?.threadId;
    }

    moveThreadById(threadId: string, stage: ThreadStage, request?: ApplyRequest): void {
        this.storageService.updateThread(threadId, t => moveThread(t, stage, request));
        this.refreshThreadComments();
    }

    replyToThreadById(threadId: string, text: string): void {
        this.storageService.addReplyToThread(threadId, text, this.ownUser);
        this.storageService.updateThread(threadId, t => moveThread(t, 'claude', t.request));
        this.refreshThreadComments();
    }

    addReply(thread: vscode.CommentThread, text: string): void {
        const data = (thread as any).__threadData as ThreadData | undefined;
        if (!data) { return; }

        const author = os.userInfo().username;
        const comment = this.storageService.addReplyToThread(data.threadId, text, author);
        if (comment) {
            this.storageService.updateThread(data.threadId, t => moveThread(t, 'claude', t.request));
            thread.comments = [...thread.comments, this.toVscodeComment(comment)];
            this.restyleAll(data.threadId);
        }
    }

    deleteComment(thread: vscode.CommentThread, comment: vscode.Comment): void {
        const data = (thread as any).__threadData as ThreadData | undefined;
        if (!data) { return; }

        const storedThread = this.storageService.loadComments()
            ?.threads.find(t => t.id === data.threadId);
        if (!storedThread) { return; }

        const storageId = (comment as any).__id as string | undefined;
        const ts = comment.timestamp?.getTime();
        const target = storageId
            ? storedThread.comments.find(c => c.id === storageId)
            : storedThread.comments.find(c => new Date(c.timestamp).getTime() === ts);
        if (!target) { return; }

        this.storageService.deleteComment(data.threadId, target.id);
        this.refreshThreadComments();
    }

    findThreadForComment(comment: vscode.Comment): vscode.CommentThread | undefined {
        for (const thread of this.threads.values()) {
            if (thread.comments.includes(comment)) {
                return thread;
            }
        }
        return undefined;
    }

    private clearAllThreads(): void {
        for (const thread of this.threads.values()) {
            thread.dispose();
        }
        this.threads.clear();
    }

    dispose(): void {
        this.clearAllThreads();
    }
}

function gitUriToRelPath(root: vscode.Uri, uri: vscode.Uri): string | undefined {
    try {
        return relativeToRoot(root, vscode.Uri.file(uri.path));
    } catch {
        return undefined;
    }
}

function normalizeCode(s: string): string {
    const lines = s.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, ''));
    while (lines.length && lines[0] === '') { lines.shift(); }
    while (lines.length && lines[lines.length - 1] === '') { lines.pop(); }
    return lines.join('\n');
}

function placementCode(anchor: { code: string; movedTo?: string }): string {
    return anchor.movedTo ?? anchor.code;
}

function findBlockLine(text: string, block: string): number {
    const blockLines = normalizeCode(block).split('\n');
    if (blockLines.length === 0 || blockLines[0] === '') { return -1; }
    const docLines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, ''));
    for (let i = 0; i + blockLines.length <= docLines.length; i++) {
        let ok = true;
        for (let j = 0; j < blockLines.length; j++) {
            if (docLines[i + j] !== blockLines[j]) { ok = false; break; }
        }
        if (ok) { return i; }
    }
    return -1;
}

function lineSimilarity(a: string, b: string): number {
    const toks = (s: string) => new Set(s.toLowerCase().split(/[^a-z0-9_]+/i).filter(Boolean));
    const ta = toks(a), tb = toks(b);
    if (ta.size === 0 || tb.size === 0) { return 0; }
    let inter = 0;
    for (const x of ta) { if (tb.has(x)) { inter++; } }
    return inter / (ta.size + tb.size - inter);
}

function findBlockLineFuzzy(text: string, block: string, threshold = 0.5): number {
    const norm = normalizeCode(block).split('\n');
    const key = norm.reduce((a, b) => (b.length > a.length ? b : a), '');
    if (key.trim().length < 12) { return -1; }
    const keyIdx = norm.indexOf(key);
    const docLines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, ''));
    let best = -1, bestScore = threshold;
    for (let i = 0; i < docLines.length; i++) {
        const s = lineSimilarity(docLines[i], key);
        if (s > bestScore) { bestScore = s; best = i; }
    }
    return best < 0 ? -1 : Math.max(0, best - keyIdx);
}

function langFromPath(filePath: string): string {
    const ext = filePath.slice(filePath.lastIndexOf('.') + 1).toLowerCase();
    const byExt: Record<string, string> = {
        ts: 'typescript', tsx: 'typescriptreact', js: 'javascript', jsx: 'javascriptreact',
        nr: 'rust', rs: 'rust', sol: 'solidity', py: 'python', go: 'go',
        json: 'json', md: 'markdown', sh: 'shellscript', yml: 'yaml', yaml: 'yaml', toml: 'toml',
    };
    return byExt[ext] ?? '';
}
