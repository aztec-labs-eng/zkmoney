import * as vscode from 'vscode';
import { GitService } from '../git/gitService';

interface ContentSource {
    gitService: GitService;
    snapshot: (filePath: string) => Promise<string>;
}

export class GitFileContentProvider implements vscode.FileSystemProvider {
    private _onDidChangeFile = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
    readonly onDidChangeFile = this._onDidChangeFile.event;
    private sources = new Map<string, ContentSource>();
    private mtime = Date.now();

    addSource(key: string, source: ContentSource): void {
        this.sources.set(key, source);
    }

    private async readContent(uri: vscode.Uri): Promise<string> {
        const filePath = uri.path.startsWith('/') ? uri.path.slice(1) : uri.path;
        const params = new URLSearchParams(uri.query);
        const source = this.sources.get(uri.authority);
        if (!source) {
            return '';
        }

        if (params.get('snapshot')) {
            return source.snapshot(filePath);
        }

        const blob = params.get('blob');
        if (blob) {
            return source.gitService.getBlobContent(blob);
        }

        const ref = params.get('ref');
        if (!ref) {
            return '';
        }

        return source.gitService.getFileContent(ref, filePath);
    }

    async readFile(uri: vscode.Uri): Promise<Uint8Array> {
        return Buffer.from(await this.readContent(uri), 'utf8');
    }

    async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
        return {
            type: vscode.FileType.File,
            ctime: 0,
            mtime: this.mtime,
            size: (await this.readFile(uri)).byteLength,
        };
    }

    watch(): vscode.Disposable {
        return new vscode.Disposable(() => {});
    }

    readDirectory(): [string, vscode.FileType][] {
        throw vscode.FileSystemError.NoPermissions();
    }

    createDirectory(): void {
        throw vscode.FileSystemError.NoPermissions();
    }

    writeFile(): void {
        throw vscode.FileSystemError.NoPermissions();
    }

    delete(): void {
        throw vscode.FileSystemError.NoPermissions();
    }

    rename(): void {
        throw vscode.FileSystemError.NoPermissions();
    }

    refresh(): void {
        this.mtime++;
        const changes: vscode.FileChangeEvent[] = [];
        for (const doc of vscode.workspace.textDocuments) {
            if (doc.uri.scheme === 'git-local-review') {
                changes.push({ type: vscode.FileChangeType.Changed, uri: doc.uri });
            }
        }
        if (changes.length > 0) {
            this._onDidChangeFile.fire(changes);
        }
    }

    dispose(): void {
        this._onDidChangeFile.dispose();
    }
}
