import * as vscode from "vscode";
import { FileChange, CommitInfo } from "../types";
import { GitService, DiffHunk } from "../git/gitService";
import { StorageService } from "../storage/storageService";
import { stageOf } from "../stage";
import { LocalPrManager } from "../services/localPrManager";

export type ChangedFileTreeItem =
  | SectionItem
  | FileChangeItem
  | CommitItem
  | MessageItem;

type SectionType = "toReview" | "reviewed" | "commits";

export class ChangedFilesProvider
  implements vscode.TreeDataProvider<ChangedFileTreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<
    ChangedFileTreeItem | undefined
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private files: FileChange[] = [];
  private commits: CommitInfo[] = [];
  private baseRef: string = "";
  private hasActiveReview = false;
  private reviewedFiles: Set<string> = new Set();
  private reviewedHashes: Map<string, string> = new Map();
  private currentHashes: Map<string, string> = new Map();
  private incrementBases: Map<string, string> = new Map();
  private partialHunkCounts: Map<string, number> = new Map();

  private sections: SectionItem[] = [];
  private parents = new Map<ChangedFileTreeItem, ChangedFileTreeItem>();

  constructor(
    private gitService: GitService,
    private storageService: StorageService,
    private localPrManager: LocalPrManager,
    readonly root: vscode.Uri,
    readonly base?: string,
  ) {
    this.reviewedFiles = new Set(localPrManager.getReviewedFiles());
    this.reviewedHashes = new Map(
      Object.entries(localPrManager.getReviewedHashes()),
    );
  }

  getTreeItem(element: ChangedFileTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: ChangedFileTreeItem): ChangedFileTreeItem[] {
    if (!element) {
      return this.buildRootSections();
    }
    if (element instanceof SectionItem) {
      return element.getChildren();
    }
    return [];
  }

  getParent(element: ChangedFileTreeItem): ChangedFileTreeItem | undefined {
    return this.parents.get(element);
  }

  owns(element: ChangedFileTreeItem): boolean {
    return (
      this.parents.has(element) ||
      this.sections.includes(element as SectionItem)
    );
  }

  getBaseRef(): string {
    return this.baseRef;
  }

  private buildRootSections(): ChangedFileTreeItem[] {
    this.sections = [];
    this.parents.clear();

    if (this.files.length === 0 && this.commits.length === 0) {
      if (!this.hasActiveReview) {
        return [];
      }
      return [new MessageItem("No changes vs the base branch")];
    }

    const toReview = this.files.filter(
      (f) => !this.reviewedFiles.has(f.filePath),
    );
    const reviewed = this.files.filter(
      (f) =>
        this.reviewedFiles.has(f.filePath) ||
        this.incrementBases.has(f.filePath),
    );

    if (toReview.length > 0) {
      const section = new SectionItem(
        "To Review",
        "toReview",
        this.buildFileList(toReview, false),
        toReview.length,
      );
      this.registerSectionChildren(section);
      this.sections.push(section);
    }
    if (reviewed.length > 0) {
      const section = new SectionItem(
        "Reviewed",
        "reviewed",
        this.buildFileList(reviewed, true),
        reviewed.length,
        vscode.TreeItemCollapsibleState.Collapsed,
      );
      this.registerSectionChildren(section);
      this.sections.push(section);
    }

    if (this.commits.length > 0) {
      const commitsSection = new SectionItem(
        "Commits",
        "commits",
        this.buildCommitList(),
        this.commits.length,
        vscode.TreeItemCollapsibleState.Collapsed,
      );
      this.registerSectionChildren(commitsSection);
      this.sections.push(commitsSection);
    }
    return this.sections;
  }

  private registerSectionChildren(section: SectionItem): void {
    for (const child of section.getChildren()) {
      this.parents.set(child, section);
    }
  }

  private buildFileList(
    files: FileChange[],
    reviewedView: boolean,
  ): ChangedFileTreeItem[] {
    const commentCounts = this.getCommentCounts();
    return [...files]
      .sort((a, b) => a.filePath.localeCompare(b.filePath))
      .map((f) => this.createFileItem(f, commentCounts, reviewedView));
  }

  private buildCommitList(): CommitItem[] {
    return this.commits.map((c) => new CommitItem(c));
  }

  private createFileItem(
    file: FileChange,
    commentCounts: Map<string, number>,
    reviewedView: boolean,
  ): FileChangeItem {
    const partial = this.incrementBases.has(file.filePath);
    const item = new FileChangeItem(
      file,
      this.root,
      commentCounts.get(file.filePath) || 0,
      partial,
      this.partialHunkCounts.get(file.filePath),
      reviewedView,
    );
    item.checkboxState = this.reviewedFiles.has(file.filePath)
      ? vscode.TreeItemCheckboxState.Checked
      : vscode.TreeItemCheckboxState.Unchecked;
    return item;
  }

  private getCommentCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    const comments = this.storageService.loadComments();
    if (comments) {
      for (const thread of comments.threads) {
        if (stageOf(thread) === "todo") {
          counts.set(thread.filePath, (counts.get(thread.filePath) || 0) + 1);
        }
      }
    }
    return counts;
  }

  async setFileReviewed(filePath: string, checked: boolean): Promise<void> {
    if (checked) {
      const sha = await this.snapshotFile(filePath);
      this.reviewedFiles.add(filePath);
      if (sha !== undefined) {
        this.reviewedHashes.set(filePath, sha);
      }
      this.incrementBases.delete(filePath);
    } else {
      this.reviewedFiles.delete(filePath);
      this.reviewedHashes.delete(filePath);
      this.incrementBases.delete(filePath);
    }
    this.persistReviewed();
  }

  private async bless(filePath: string): Promise<void> {
    const sha = await this.snapshotFile(filePath);
    if (sha !== undefined) {
      this.reviewedHashes.set(filePath, sha);
    }
  }

  private async snapshotFile(filePath: string): Promise<string | undefined> {
    const sha = await this.gitService.blessFile(filePath);
    if (sha) {
      return sha;
    }
    return this.currentHashes.get(filePath);
  }

  async getReviewedSnapshotContent(filePath: string): Promise<string> {
    const sha = this.reviewedHashes.get(filePath);
    if (sha) {
      return this.gitService.getBlobContent(sha);
    }
    return this.getBaseContent(filePath);
  }

  getReviewedSnapshotSha(filePath: string): string | undefined {
    return this.reviewedHashes.get(filePath);
  }

  private getBaseContent(filePath: string): Promise<string> {
    return this.gitService.getFileContent(this.baseRef || "HEAD", filePath);
  }

  private applyHunk(lines: string[], h: DiffHunk): string[] {
    const out = [...lines];
    if (h.oldCount === 0) {
      out.splice(h.oldStart, 0, ...h.newLines);
    } else {
      out.splice(h.oldStart - 1, h.oldCount, ...h.newLines);
    }
    return out;
  }

  async markHunkAtLine(
    filePath: string,
    line: number,
    side: "new" | "old" = "new",
  ): Promise<void> {
    const content = await this.getReviewedSnapshotContent(filePath);
    const hunks = await this.gitService.getHunks(content, filePath);
    if (hunks.length === 0) {
      return;
    }
    const span = (h: DiffHunk): [number, number] =>
      side === "old"
        ? [
            h.oldStart,
            h.oldCount > 0 ? h.oldStart + h.oldCount - 1 : h.oldStart,
          ]
        : [
            h.newStart,
            h.newCount > 0 ? h.newStart + h.newCount - 1 : h.newStart,
          ];
    const key = (h: DiffHunk) => (side === "old" ? h.oldStart : h.newStart);
    const contains = (h: DiffHunk) => {
      const [s, e] = span(h);
      return line >= s - 1 && line <= e + 1;
    };
    const hunk =
      hunks.find(contains) ??
      hunks.reduce((a, b) =>
        Math.abs(key(b) - line) < Math.abs(key(a) - line) ? b : a,
      );
    const next = this.applyHunk(content.split("\n"), hunk).join("\n");
    const sha = await this.gitService.writeBlob(next, filePath);
    this.reviewedHashes.set(filePath, sha);
    await this.markFullyIfComplete(filePath, sha);
    this.persistReviewed();
  }

  async markHunksInRange(
    filePath: string,
    startLine: number,
    endLine: number,
    side: "new" | "old" = "new",
  ): Promise<void> {
    const lo = Math.min(startLine, endLine);
    const hi = Math.max(startLine, endLine);
    const span = (h: DiffHunk): [number, number] =>
      side === "old"
        ? [
            h.oldStart,
            h.oldCount > 0 ? h.oldStart + h.oldCount - 1 : h.oldStart,
          ]
        : [
            h.newStart,
            h.newCount > 0 ? h.newStart + h.newCount - 1 : h.newStart,
          ];
    let sha: string | undefined;
    for (let guard = 0; guard < 5000; guard++) {
      const content = await this.getReviewedSnapshotContent(filePath);
      const hunks = await this.gitService.getHunks(content, filePath);
      const hunk = hunks.find((h) => {
        const [s, e] = span(h);
        return s - 1 <= hi && e + 1 >= lo;
      });
      if (!hunk) {
        break;
      }
      const next = this.applyHunk(content.split("\n"), hunk).join("\n");
      sha = await this.gitService.writeBlob(next, filePath);
      this.reviewedHashes.set(filePath, sha);
    }
    if (sha !== undefined) {
      await this.markFullyIfComplete(filePath, sha);
      this.persistReviewed();
    }
  }

  private async markFullyIfComplete(
    filePath: string,
    snapshotSha: string,
  ): Promise<void> {
    const cur = (await this.gitService.hashWorkingFiles([filePath])).get(
      filePath,
    );
    if (cur && cur === snapshotSha) {
      this.reviewedFiles.add(filePath);
    } else {
      this.reviewedFiles.delete(filePath);
    }
  }

  private async computePartialCounts(): Promise<void> {
    const next = new Map<string, number>();
    for (const filePath of this.incrementBases.keys()) {
      const content = await this.getReviewedSnapshotContent(filePath);
      const n = (await this.gitService.getHunks(content, filePath)).length;
      if (n > 0) {
        next.set(filePath, n);
      }
    }
    this.partialHunkCounts = next;
  }

  private persistReviewed(): void {
    this.localPrManager.setReviewedState(
      Array.from(this.reviewedFiles),
      Object.fromEntries(this.reviewedHashes),
    );
  }

  reviewedCount(): number {
    return this.reviewedFiles.size;
  }

  getReviewedFilePaths(): string[] {
    return [...this.reviewedFiles];
  }

  getPartialFilePaths(): string[] {
    return [...this.incrementBases.keys()];
  }

  toReviewCount(): number {
    return this.files.filter((f) => !this.reviewedFiles.has(f.filePath)).length;
  }

  unreviewAll(): void {
    if (this.reviewedFiles.size === 0) {
      return;
    }
    this.reviewedFiles.clear();
    this.reviewedHashes.clear();
    this.incrementBases.clear();
    this.persistReviewed();
    this._onDidChangeTreeData.fire(undefined);
  }

  async reviewAll(): Promise<void> {
    const toReview = this.files.filter(
      (f) => !this.reviewedFiles.has(f.filePath),
    );
    if (toReview.length === 0) {
      return;
    }
    const blessed = new Map<string, string | undefined>();
    for (const f of toReview) {
      blessed.set(f.filePath, await this.snapshotFile(f.filePath));
    }
    for (const [filePath, sha] of blessed) {
      this.reviewedFiles.add(filePath);
      if (sha !== undefined) {
        this.reviewedHashes.set(filePath, sha);
      }
      this.incrementBases.delete(filePath);
    }
    this.persistReviewed();
    this._onDidChangeTreeData.fire(undefined);
  }

  private async rebaseSnapshotsIfBaseAdvanced(): Promise<void> {
    const base = this.baseRef;
    if (!base) {
      return;
    }
    const prev = this.localPrManager.getReconciledBase();
    if (!prev) {
      this.localPrManager.setReconciledBase(base);
      return;
    }
    if (prev === base) {
      return;
    }

    let changed = false;
    for (const [filePath, sha] of [...this.reviewedHashes]) {
      const ours = await this.gitService.getBlobContent(sha);
      if (!ours) {
        continue;
      }
      const [oldBase, newBase] = await Promise.all([
        this.gitService.getFileContent(prev, filePath),
        this.gitService.getFileContent(base, filePath),
      ]);
      if (oldBase === newBase) {
        continue;
      }
      const { content, clean } = await this.gitService.threeWayMerge(
        ours,
        oldBase,
        newBase,
      );
      const nextSha = await this.gitService.writeBlob(
        clean ? content : newBase,
        filePath,
      );
      if (nextSha && nextSha !== sha) {
        this.reviewedHashes.set(filePath, nextSha);
        changed = true;
      }
    }
    if (changed) {
      this.persistReviewed();
    }
    this.localPrManager.setReconciledBase(base);
  }

  private async reconcileReviewed(): Promise<boolean> {
    let changed = false;
    for (const filePath of [...this.reviewedFiles]) {
      const current = this.currentHashes.get(filePath);
      if (current === undefined) {
        continue;
      }
      const stored = this.reviewedHashes.get(filePath);
      if (stored === undefined) {
        await this.bless(filePath);
        changed = true;
      } else if (stored !== current) {
        this.reviewedFiles.delete(filePath);
        changed = true;
      }
    }
    return changed;
  }

  private async computeIncrementBases(): Promise<void> {
    const next = new Map<string, string>();
    const inChangeset = new Set(this.files.map((f) => f.filePath));
    for (const [filePath, sha] of this.reviewedHashes) {
      if (this.reviewedFiles.has(filePath)) {
        continue;
      }
      if (!inChangeset.has(filePath)) {
        continue;
      }
      if (sha === this.currentHashes.get(filePath)) {
        continue;
      }
      if (await this.gitService.blobExists(sha)) {
        next.set(filePath, sha);
      }
    }
    this.incrementBases = next;
  }

  getIncrementBase(filePath: string): string | undefined {
    return this.incrementBases.get(filePath);
  }

  async refresh(): Promise<void> {
    this.reviewedFiles = new Set(this.localPrManager.getReviewedFiles());
    this.reviewedHashes = new Map(
      Object.entries(this.localPrManager.getReviewedHashes()),
    );
    const review = this.localPrManager.getActiveReview();
    this.hasActiveReview = !!review;

    if (!review) {
      this.files = [];
      this.commits = [];
      this._onDidChangeTreeData.fire(undefined);
      return;
    }

    try {
      this.baseRef = await this.gitService.resolveBranchBase(
        this.base ?? this.localPrManager.getBaseOverride(),
      );
      const [tracked, untracked, commits] = await Promise.all([
        this.gitService.getBranchFiles(this.baseRef),
        this.gitService.getUntrackedFiles(),
        this.gitService.getCommitsBetween(this.baseRef, "HEAD"),
      ]);
      this.files = [...tracked, ...untracked];
      this.commits = commits;
    } catch (e: any) {
      vscode.window.showErrorMessage(
        `Failed to get changed files: ${e.message}`,
      );
      this.files = [];
      this.commits = [];
    }

    await this.rebaseSnapshotsIfBaseAdvanced();

    this.currentHashes = await this.gitService.hashWorkingFiles(
      this.files.map((f) => f.filePath),
    );
    if (await this.reconcileReviewed()) {
      this.persistReviewed();
    }
    await this.computeIncrementBases();
    await this.computePartialCounts();

    this._onDidChangeTreeData.fire(undefined);
  }

  getAllExpandableItems(): ChangedFileTreeItem[] {
    return [...this.sections];
  }

  getAllFileItems(): FileChangeItem[] {
    if (this.sections.length === 0) {
      this.buildRootSections();
    }
    const items: FileChangeItem[] = [];
    for (const section of this.sections) {
      for (const child of section.getChildren()) {
        if (child instanceof FileChangeItem) {
          items.push(child);
        }
      }
    }
    return items;
  }

  getAllFilePaths(): string[] {
    return this.files.map((f) => f.filePath);
  }

  findFileItem(filePath: string): FileChangeItem | undefined {
    const matches = this.files.filter((f) => f.filePath === filePath);
    if (matches.length === 0) {
      return undefined;
    }
    const rank: Record<string, number> = {
      unstaged: 0,
      untracked: 1,
      staged: 2,
    };
    const chosen = [...matches].sort(
      (a, b) => (rank[a.stage ?? ""] ?? 3) - (rank[b.stage ?? ""] ?? 3),
    )[0];
    const count = this.getCommentCounts().get(filePath) || 0;
    return new FileChangeItem(chosen, this.root, count);
  }

  clear(): void {
    this.files = [];
    this.commits = [];
    this.hasActiveReview = false;
    this.reviewedFiles.clear();
    this.reviewedHashes.clear();
    this.currentHashes.clear();
    this.incrementBases.clear();
    this.partialHunkCounts.clear();
    this._onDidChangeTreeData.fire(undefined);
  }

  fireChange(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}

export interface ChangesEntry {
  key: string;
  title: string;
  path: string;
  files?: ChangedFilesProvider;
}

export class ChangesTree
  implements vscode.TreeDataProvider<ChangedFileTreeItem | WorktreeItem>
{
  private _onDidChangeTreeData = new vscode.EventEmitter<undefined>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;
  private nodes = new Map<ChangesEntry, WorktreeItem>();
  private subs: vscode.Disposable[];

  constructor(
    private entries: ChangesEntry[],
    private stacked: boolean,
  ) {
    this.subs = entries.flatMap((e) =>
      e.files
        ? [e.files.onDidChangeTreeData(() => this._onDidChangeTreeData.fire(undefined))]
        : [],
    );
  }

  getTreeItem(element: ChangedFileTreeItem | WorktreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(
    element?: ChangedFileTreeItem | WorktreeItem,
  ): (ChangedFileTreeItem | WorktreeItem)[] {
    if (!element) {
      if (!this.stacked) {
        return this.entries[0]?.files?.getChildren() ?? [];
      }
      return this.entries.map((e) => {
        const node = new WorktreeItem(e);
        this.nodes.set(e, node);
        return node;
      });
    }
    if (element instanceof WorktreeItem) {
      return element.entry.files?.getChildren() ?? [];
    }
    return this.ownerOf(element)?.getChildren(element) ?? [];
  }

  getParent(
    element: ChangedFileTreeItem | WorktreeItem,
  ): ChangedFileTreeItem | WorktreeItem | undefined {
    if (element instanceof WorktreeItem) {
      return undefined;
    }
    const entry = this.entries.find((e) => e.files?.owns(element));
    const parent = entry?.files?.getParent(element);
    if (parent || !this.stacked || !entry) {
      return parent;
    }
    return this.nodes.get(entry);
  }

  ownerOf(element: ChangedFileTreeItem): ChangedFilesProvider | undefined {
    return this.entries.find((e) => e.files?.owns(element))?.files;
  }

  toReviewCount(): number {
    return this.entries.reduce((n, e) => n + (e.files?.toReviewCount() ?? 0), 0);
  }

  getAllExpandableItems(): (ChangedFileTreeItem | WorktreeItem)[] {
    return [
      ...this.nodes.values(),
      ...this.entries.flatMap((e) => e.files?.getAllExpandableItems() ?? []),
    ];
  }

  getAllFileItems(): FileChangeItem[] {
    return this.entries.flatMap((e) => e.files?.getAllFileItems() ?? []);
  }

  fireChange(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  dispose(): void {
    vscode.Disposable.from(...this.subs).dispose();
    this._onDidChangeTreeData.dispose();
  }
}

export class WorktreeItem extends vscode.TreeItem {
  constructor(public readonly entry: ChangesEntry) {
    super(
      entry.title,
      entry.files
        ? vscode.TreeItemCollapsibleState.Expanded
        : vscode.TreeItemCollapsibleState.None,
    );
    this.id = `worktree.${entry.key}`;
    if (!entry.files) {
      this.description = "missing";
      this.tooltip = `${entry.path} does not exist, so the stack skips it.`;
      this.iconPath = new vscode.ThemeIcon(
        "warning",
        new vscode.ThemeColor("list.warningForeground"),
      );
      this.contextValue = "worktree.missing";
      return;
    }
    const n = entry.files.toReviewCount();
    const status =
      entry.files.getAllFilePaths().length === 0
        ? "no changes"
        : n > 0
          ? `${n} to review`
          : "reviewed";
    this.description = [status, entry.files.base && `base: ${entry.files.base}`]
      .filter(Boolean)
      .join(" · ");
    this.tooltip = entry.path;
    this.iconPath = new vscode.ThemeIcon("repo");
    this.contextValue = "worktree";
  }
}

export class SectionItem extends vscode.TreeItem {
  private children: ChangedFileTreeItem[];

  constructor(
    label: string,
    public readonly sectionType: SectionType,
    children: ChangedFileTreeItem[],
    count: number,
    collapsibleState: vscode.TreeItemCollapsibleState = vscode
      .TreeItemCollapsibleState.Expanded,
  ) {
    super(label, collapsibleState);
    this.children = children;
    this.description = `${count}`;
    this.contextValue = `section.${sectionType}`;
    this.iconPath = SectionItem.iconFor(sectionType);
  }

  private static iconFor(sectionType: SectionType): vscode.ThemeIcon {
    switch (sectionType) {
      case "commits":
        return new vscode.ThemeIcon("git-commit");
      case "reviewed":
        return new vscode.ThemeIcon("verified");
      case "toReview":
        return new vscode.ThemeIcon("edit");
      default:
        return new vscode.ThemeIcon("files");
    }
  }

  getChildren(): ChangedFileTreeItem[] {
    return this.children;
  }
}

export class FileChangeItem extends vscode.TreeItem {
  constructor(
    public readonly fileChange: FileChange,
    public readonly root: vscode.Uri,
    public readonly commentCount: number = 0,
    partial: boolean = false,
    hunksLeft?: number,
    public readonly reviewedView: boolean = false,
  ) {
    const fp = fileChange.filePath;
    const slashIdx = fp.lastIndexOf("/");
    const baseName = slashIdx === -1 ? fp : fp.substring(slashIdx + 1);
    const dirName = slashIdx === -1 ? "" : fp.substring(0, slashIdx);
    super(
      partial ? `● ${baseName}` : baseName,
      vscode.TreeItemCollapsibleState.None,
    );

    this.resourceUri = vscode.Uri.joinPath(root, fp);
    if (fileChange.status === "deleted") {
      this.iconPath = new vscode.ThemeIcon(
        "diff-removed",
        new vscode.ThemeColor("gitDecoration.deletedResourceForeground"),
      );
    }

    const countLabel = commentCount > 0 ? `\u{1F4AC} ${commentCount}` : "";
    const hunksLabel = hunksLeft ? `${hunksLeft} to review` : "";
    this.description = [hunksLabel, countLabel, dirName]
      .filter(Boolean)
      .join(" · ");
    const stageNote = fileChange.stage ? ` (${fileChange.stage})` : "";
    const partialNote = partial ? " — partially reviewed" : "";
    this.tooltip =
      `${fileChange.status}${stageNote}: ${fp}` +
      partialNote +
      (commentCount > 0
        ? ` — ${commentCount} comment${commentCount > 1 ? "s" : ""} to do`
        : "");
    this.contextValue = `fileChange.${fileChange.stage ?? "branch"}${reviewedView ? ".reviewed" : ""}`;

    this.command = {
      command: "localPrReview.openDiff",
      title: "Open Diff",
      arguments: [this],
    };
  }
}

export class CommitItem extends vscode.TreeItem {
  constructor(public readonly commit: CommitInfo) {
    super(commit.message, vscode.TreeItemCollapsibleState.None);
    this.description = commit.relativeDate;
    this.tooltip = `${commit.shortHash} by ${commit.author}\n${commit.message}\n${commit.relativeDate}`;
    this.iconPath = new vscode.ThemeIcon("git-commit");
    this.contextValue = "commit";
  }
}

export class MessageItem extends vscode.TreeItem {
  constructor(label: string, tooltip?: string) {
    super(label, vscode.TreeItemCollapsibleState.None);
    this.tooltip = tooltip;
    this.iconPath = new vscode.ThemeIcon("info");
    this.contextValue = "message";
  }
}
