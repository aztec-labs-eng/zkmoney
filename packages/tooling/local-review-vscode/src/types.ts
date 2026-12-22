import * as vscode from 'vscode';

export type ReviewMode = 'uncommitted' | 'branch';

export interface LocalPr {
    id: string;
    sourceBranch: string;
    targetBranch: string;
    sourceCommit: string;
    targetCommit: string;
    createdAt: string;
    reviewedFiles?: string[];
    reviewedHashes?: { [filePath: string]: string };
    mode?: ReviewMode;
    baseRef?: string;
    reconciledBase?: string;
}

export type FileStage = 'staged' | 'unstaged' | 'untracked';

export interface FileChange {
    status: FileChangeStatus;
    filePath: string;
    oldFilePath?: string;
    stage?: FileStage;
}

export type FileChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export type ThreadStage = 'todo' | 'claude' | 'later' | 'closed';

export type ApplyRequest = 'apply' | 'apply-close';

export interface ReviewThread {
    id: string;
    filePath: string;
    startLine: number;
    endLine: number;
    stage?: ThreadStage;
    state?: 'resolved' | 'unresolved';
    request?: ApplyRequest;
    comments: ReviewComment[];
    onWorkingTree?: boolean;
    applied?: boolean;
    anchor?: { code: string; movedTo?: string };
    autoBefore?: boolean;
}

export interface ReviewComment {
    id: string;
    body: string;
    author: string;
    timestamp: string;
}

export interface CommentsFile {
    version: number;
    sourceBranch: string;
    targetBranch: string;
    sourceCommit: string;
    targetCommit: string;
    threads: ReviewThread[];
}

export interface LocalPrRegistry {
    version: number;
    reviews: LocalPr[];
    activeReviewId?: string;
    anchorsReset?: boolean;
}

export interface GitApi {
    repositories: GitRepository[];
    onDidOpenRepository: (cb: (repo: GitRepository) => void) => vscode.Disposable;
    openRepository?: (root: vscode.Uri) => Promise<GitRepository | null>;
}

export interface GitRepository {
    rootUri: vscode.Uri;
    state: {
        HEAD?: {
            name?: string;
            commit?: string;
        };
        onDidChange: vscode.Event<void>;
    };
    getBranches(query: { remote?: boolean }): Promise<GitBranch[]>;
}

export interface GitBranch {
    name?: string;
    commit?: string;
    type?: number;
}

export interface CommitInfo {
    hash: string;
    shortHash: string;
    message: string;
    author: string;
    date: string;
    relativeDate: string;
}
