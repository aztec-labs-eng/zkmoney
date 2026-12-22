import * as vscode from 'vscode';
import * as os from 'os';
import { StorageService } from '../storage/storageService';
import { ReviewThread, ThreadStage } from '../types';
import { isOwnAuthor, isOwnThread } from '../identity';
import { stageOf, stageTag, STAGE_LABEL } from '../stage';

const GROUPS: { stage: ThreadStage; expanded: boolean }[] = [
    { stage: 'todo', expanded: true },
    { stage: 'claude', expanded: true },
    { stage: 'later', expanded: false },
    { stage: 'closed', expanded: false },
];

export interface CommentsEntry {
    key: string;
    title: string;
    root: vscode.Uri;
    storage?: StorageService;
}

export class LocalCommentsProvider implements vscode.TreeDataProvider<vscode.TreeItem> {
    private _onDidChangeTreeData = new vscode.EventEmitter<vscode.TreeItem | undefined>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    constructor(
        private entries: CommentsEntry[],
        private stacked: boolean
    ) {}

    getTreeItem(element: vscode.TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: vscode.TreeItem): vscode.TreeItem[] {
        if (element instanceof CommentGroupItem || element instanceof WorktreeCommentsItem) {
            return element.children;
        }
        if (!this.stacked) {
            const entry = this.entries[0];
            const { todo, groups } = entry ? this.groupsOf(entry) : { todo: 0, groups: [] };
            if (groups.length === 0) {
                return [];
            }
            return [new StepThroughHeaderItem(todo), ...groups];
        }
        const sections = this.entries.map(e => ({ e, ...this.groupsOf(e) }));
        const todo = sections.reduce((n, s) => n + s.todo, 0);
        return [
            new StepThroughHeaderItem(todo),
            ...sections.map(s => new WorktreeCommentsItem(s.e, s.groups, s.todo)),
        ];
    }

    private groupsOf(entry: CommentsEntry): { todo: number; groups: CommentGroupItem[] } {
        const storage = entry.storage;
        const comments = storage?.loadComments();
        if (!storage || !comments || comments.threads.length === 0) {
            return { todo: 0, groups: [] };
        }
        const ownUser = os.userInfo().username;

        const byStage = new Map<ThreadStage, CommentNavItem[]>();
        const sorted = [...comments.threads].sort((a, b) =>
            a.filePath.localeCompare(b.filePath) || a.startLine - b.startLine);
        for (const t of sorted) {
            const stage = stageOf(t);
            const item = new CommentNavItem(
                t, entry.root, ownUser, storage.outdatedThreadIds.has(t.id));
            (byStage.get(stage) ?? byStage.set(stage, []).get(stage)!).push(item);
        }

        const groups: CommentGroupItem[] = [];
        for (const g of GROUPS) {
            const children = byStage.get(g.stage);
            if (!children || children.length === 0) { continue; }
            const id = this.stacked ? `commentGroup.${entry.key}.${g.stage}` : `commentGroup.${g.stage}`;
            groups.push(new CommentGroupItem(g.stage, children, g.expanded, id));
        }
        return { todo: (byStage.get('todo') ?? []).length, groups };
    }

    refresh(): void {
        this._onDidChangeTreeData.fire(undefined);
    }

    dispose(): void {
        this._onDidChangeTreeData.dispose();
    }
}

const dim = new vscode.ThemeColor('descriptionForeground');

const STAGE_ICONS: Record<ThreadStage, vscode.ThemeIcon> = {
    todo: new vscode.ThemeIcon('person', new vscode.ThemeColor('localPrReview.unresolvedCommentForeground')),
    claude: new vscode.ThemeIcon('sparkle'),
    later: new vscode.ThemeIcon('watch', dim),
    closed: new vscode.ThemeIcon('archive', dim),
};

function rowIcon(thread: ReviewThread): vscode.ThemeIcon {
    const stage = stageOf(thread);
    if (stage !== 'closed') { return STAGE_ICONS[stage]; }
    return new vscode.ThemeIcon(thread.applied ? 'tools' : 'trash', dim);
}

const STATUS_NOTE: Record<ThreadStage, string> = {
    todo: '  _(to do — your move)_',
    claude: '  _(with Claude — the next /address-review acts on it)_',
    later: '  _(later — back in To do after the next /address-review)_',
    closed: '  _(closed)_',
};

export class CommentNavItem extends vscode.TreeItem {
    readonly threadId: string;

    constructor(
        thread: ReviewThread,
        readonly root: vscode.Uri,
        ownUser: string,
        outdated = false
    ) {
        const base = thread.filePath.substring(thread.filePath.lastIndexOf('/') + 1);
        super(`${base}:${thread.startLine + 1}`, vscode.TreeItemCollapsibleState.None);
        this.threadId = thread.id;
        const stage = stageOf(thread);

        const author = thread.comments[0]?.author ?? '';
        const snippet = (thread.comments[0]?.body ?? '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 80);
        const replies = thread.comments.length > 1 ? ` +${thread.comments.length - 1}` : '';
        const who = isOwnThread(thread, ownUser) ? '' : `${author}: `;
        const prefix = (outdated && stage !== 'closed' ? 'outdated · ' : '') + `${stageTag(thread)} · `;
        this.description = prefix + who + snippet + replies;

        const tip = new vscode.MarkdownString(
            `**${thread.filePath}:${thread.startLine + 1}**` +
            STATUS_NOTE[stage] + '\n\n' +
            thread.comments.map(c => `**${isOwnAuthor(c.author, ownUser) ? 'you' : c.author}:** ${c.body}`).join('\n\n')
        );
        this.tooltip = tip;

        this.iconPath = rowIcon(thread);
        this.contextValue = 'commentNav.' + (stage === 'claude' && thread.request
            ? `${stage}.${thread.request}`
            : stage);

        this.command = {
            command: 'localPrReview.openCommentInDiff',
            title: 'Go to Comment',
            arguments: [{
                root: root.fsPath,
                filePath: thread.filePath,
                startLine: thread.startLine,
                before: thread.onWorkingTree === false,
                anchor: thread.anchor?.code,
            }],
        };
    }
}

export class CommentGroupItem extends vscode.TreeItem {
    constructor(
        stage: ThreadStage,
        public readonly children: CommentNavItem[],
        expanded: boolean,
        id: string
    ) {
        super(STAGE_LABEL[stage], expanded
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.Collapsed);
        this.id = id;
        this.description = `${children.length}`;
        this.contextValue = `commentGroup.${stage}`;
        this.iconPath = STAGE_ICONS[stage];
    }
}

export class WorktreeCommentsItem extends vscode.TreeItem {
    constructor(
        entry: CommentsEntry,
        public readonly children: CommentGroupItem[],
        todoCount: number
    ) {
        super(entry.title, entry.storage && children.length > 0
            ? vscode.TreeItemCollapsibleState.Expanded
            : vscode.TreeItemCollapsibleState.None);
        this.id = `commentWorktree.${entry.key}`;
        if (!entry.storage) {
            this.description = 'missing';
            this.tooltip = `${entry.root.fsPath} does not exist, so the stack skips it.`;
            this.iconPath = new vscode.ThemeIcon('warning', new vscode.ThemeColor('list.warningForeground'));
            this.contextValue = 'commentWorktree.missing';
            return;
        }
        this.description = children.length === 0 ? 'no threads'
            : todoCount > 0 ? `${todoCount} to do`
            : 'nothing to do';
        this.tooltip = entry.root.fsPath;
        this.iconPath = new vscode.ThemeIcon('repo');
        this.contextValue = 'commentWorktree';
    }
}

export class StepThroughHeaderItem extends vscode.TreeItem {
    constructor(todoCount: number) {
        super(todoCount > 0 ? 'Step through' : 'Nothing to do', vscode.TreeItemCollapsibleState.None);
        if (todoCount > 0) {
            this.description = `${todoCount} to do`;
            this.iconPath = new vscode.ThemeIcon(
                'checklist', new vscode.ThemeColor('localPrReview.unresolvedCommentForeground'));
            this.command = { command: 'localPrReview.stepThrough', title: 'Step through To do' };
            this.tooltip = 'Go through the To do threads one at a time';
        } else {
            this.iconPath = new vscode.ThemeIcon('check', dim);
            this.tooltip = 'No threads are waiting for you';
        }
        this.contextValue = 'commentNav.stepThroughHeader';
    }
}
