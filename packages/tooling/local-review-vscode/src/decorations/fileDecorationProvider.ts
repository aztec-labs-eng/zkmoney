import * as vscode from 'vscode';
import { StorageService } from '../storage/storageService';
import { stageOf } from '../stage';

export class ReviewFileDecorationProvider implements vscode.FileDecorationProvider {
    private _onDidChangeFileDecorations = new vscode.EventEmitter<vscode.Uri | vscode.Uri[] | undefined>();
    readonly onDidChangeFileDecorations = this._onDidChangeFileDecorations.event;

    constructor(
        private storageService: StorageService,
        private root: vscode.Uri
    ) {}

    provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
        if (uri.scheme !== 'file') {
            return undefined;
        }

        const workspaceRoot = this.root.fsPath;

        const absolutePath = uri.fsPath;
        if (!absolutePath.startsWith(workspaceRoot)) {
            return undefined;
        }

        const relativePath = absolutePath
            .slice(workspaceRoot.length)
            .replace(/\\/g, '/')
            .replace(/^\//, '');

        const count = this.getTodoCount(relativePath);
        if (count === 0) {
            return undefined;
        }

        return {
            badge: `${count}`,
            tooltip: `${count} review comment${count > 1 ? 's' : ''} to do`,
            color: new vscode.ThemeColor('localPrReview.unresolvedCommentForeground'),
            propagate: true,
        };
    }

    private getTodoCount(filePath: string): number {
        const comments = this.storageService.loadComments();
        if (!comments) {
            return 0;
        }

        return comments.threads.filter(
            t => t.filePath === filePath && stageOf(t) === 'todo'
        ).length;
    }

    refresh(): void {
        this._onDidChangeFileDecorations.fire(undefined);
    }

    dispose(): void {
        this._onDidChangeFileDecorations.dispose();
    }
}
