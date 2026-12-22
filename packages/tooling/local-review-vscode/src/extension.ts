import * as vscode from "vscode";
import { isUnderRoot, relativeToRoot } from "./reviewRoot";
import { GitService } from "./git/gitService";
import { GitFileContentProvider } from "./git/gitFileContentProvider";
import { LocalPrManager } from "./services/localPrManager";
import { StorageService } from "./storage/storageService";
import {
  ChangedFilesProvider,
  ChangesTree,
  FileChangeItem,
  SectionItem,
} from "./views/changedFilesProvider";
import { LocalPrsProvider, LocalPrItem } from "./views/localPrsProvider";
import {
  LocalCommentsProvider,
  CommentNavItem,
} from "./views/localCommentsProvider";
import {
  ReviewCommentController,
  createReviewController,
} from "./comments/commentController";
import { runStepThrough } from "./triage/triageController";
import { ApplyRequest, LocalPr, ThreadStage } from "./types";
import * as os from "os";
import * as cp from "child_process";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { LocalReviewTool } from "./tools/localReviewTool";
import { ReviewFileDecorationProvider } from "./decorations/fileDecorationProvider";
import { SuggestChangePanel } from "./views/suggestChangePanel";
import {
  ReviewChoice,
  StackFile,
  parseStack,
  readStacks,
  reviewChoices,
  stackHeader,
  stacksDir,
  worktreeTitle,
} from "./stack";

const REVIEW_ROOT_KEY = "localPrReview.reviewRoot";
const REVIEW_STACK_KEY = "localPrReview.reviewStack";

interface ReviewTarget {
  root: string;
  title?: string;
  base?: string;
}

interface SessionPlan {
  targets: ReviewTarget[];
  stacked: boolean;
  header: string | undefined;
}

export async function activate(context: vscode.ExtensionContext) {
  const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
  if (!folder) {
    vscode.window.showInformationMessage(
      "Local PR Review: Open a Git repository folder to use this extension.",
    );
    return;
  }

  let session: vscode.Disposable[] = [];
  const endSession = () => {
    vscode.Disposable.from(...session).dispose();
    session = [];
  };
  let reviewing: { stack?: string; root?: string } = {};
  let starting: Promise<void> = Promise.resolve();
  const start = () => {
    const run = starting.then(async () => {
      endSession();
      const stackFile = context.workspaceState.get<string>(REVIEW_STACK_KEY);
      if (stackFile) {
        let stack: StackFile | undefined;
        try {
          stack = parseStack(fs.readFileSync(stackFile, "utf8"));
        } catch (e: any) {
          vscode.window.showWarningMessage(
            `Local Review: cannot read the stack ${stackFile} (${e.message}), so the panel reviews one worktree.`,
          );
        }
        if (stack) {
          reviewing = { stack: stackFile };
          await startSession(context, session, {
            targets: stack.worktrees.map((w) => ({
              root: w.path,
              title: worktreeTitle(w),
              base: w.base,
            })),
            stacked: true,
            header: stackHeader(stack),
          });
          session.push(watchStack(stackFile, stack, start));
          return;
        }
      }
      const saved = context.workspaceState.get<string>(REVIEW_ROOT_KEY);
      const root = saved && fs.existsSync(saved) ? vscode.Uri.file(saved) : folder;
      reviewing = { root: root.fsPath };
      const label = path.basename(root.fsPath);
      await startSession(context, session, {
        targets: [{ root: root.fsPath }],
        stacked: false,
        header: label,
      });
    });
    starting = run.catch((e: unknown) => {
      vscode.window.showErrorMessage(
        `Local Review: cannot start the review: ${e instanceof Error ? e.message : String(e)}`,
      );
    });
    return starting;
  };

  const isCurrent = (choice: { stack?: string; root?: string }) =>
    choice.stack
      ? choice.stack === reviewing.stack
      : choice.root === reviewing.root &&
        !context.workspaceState.get<string>(REVIEW_STACK_KEY);
  const switchTo = async (choice: { stack?: string; root?: string }) => {
    if (choice.stack) {
      await context.workspaceState.update(REVIEW_STACK_KEY, choice.stack);
    } else {
      await context.workspaceState.update(REVIEW_STACK_KEY, undefined);
      await context.workspaceState.update(
        REVIEW_ROOT_KEY,
        choice.root === folder.fsPath ? undefined : choice.root,
      );
    }
    await closeReviewEditors();
    await start();
  };

  const pickReview = async () => {
    const commonDir = gitCommonDir(folder.fsPath);
    const choices = reviewChoices(
      folder.fsPath,
      listWorktrees(folder.fsPath),
      commonDir ? readStacks(stacksDir(commonDir)) : [],
      reviewing,
    );
    const items = choices.map((c): vscode.QuickPickItem & { choice: ReviewChoice } => {
      const current = "current" in c && c.current ? "current" : undefined;
      const join = (...parts: (string | undefined)[]) =>
        parts.filter(Boolean).join(" · ") || undefined;
      switch (c.kind) {
        case "heading":
          return { label: c.label, kind: vscode.QuickPickItemKind.Separator, choice: c };
        case "stack": {
          const n = c.stack.worktrees.length;
          return {
            label: `$(layers) All ${n === 1 ? "1 PR" : `${n} PRs`}`,
            description: join(c.stack.umbrella, current),
            choice: c,
          };
        }
        case "worktree":
          return {
            label: c.window ? "$(window) This window" : `$(repo) ${path.basename(c.root)}`,
            description: join(c.issue, c.branch, current),
            detail: c.root,
            choice: c,
          };
        case "unreadable":
          return {
            label: `$(warning) ${path.basename(c.file)}`,
            description: `unreadable: ${c.error}`,
            detail: c.file,
            choice: c,
          };
      }
    });
    const picked = (
      await vscode.window.showQuickPick(items, {
        placeHolder: "What to review: a stack of PRs or one worktree",
        matchOnDescription: true,
        matchOnDetail: true,
      })
    )?.choice;
    if (!picked || picked.kind === "heading") {
      return;
    }
    if (picked.kind === "unreadable") {
      vscode.window.showErrorMessage(`Local Review: cannot read ${picked.file}: ${picked.error}`);
      return;
    }
    const choice = picked.kind === "stack" ? { stack: picked.file } : { root: picked.root };
    if (!isCurrent(choice)) {
      await switchTo(choice);
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("localPrReview.setReviewWorktree", pickReview),
    vscode.commands.registerCommand("localPrReview.reviewStack", pickReview),
    { dispose: endSession },
  );

  await start();
}

async function closeReviewEditors(): Promise<void> {
  const isReview = (uri: unknown) =>
    uri instanceof vscode.Uri && uri.scheme === "git-local-review";
  const tabs = vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => {
      const input = tab.input;
      if (input instanceof vscode.TabInputTextDiff) {
        return isReview(input.original) || isReview(input.modified);
      }
      return input instanceof vscode.TabInputText && isReview(input.uri);
    });
  await vscode.window.tabGroups.close(tabs);
}

function watchStack(file: string, stack: StackFile, restart: () => void): vscode.Disposable {
  const shape = (s: StackFile) => JSON.stringify([s.umbrella, s.title, s.worktrees]);
  const watcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(vscode.Uri.file(path.dirname(file)), path.basename(file)),
  );
  const onChange = () => {
    let next: string;
    try {
      next = shape(parseStack(fs.readFileSync(file, "utf8")));
    } catch {
      return;
    }
    if (next !== shape(stack)) {
      restart();
    }
  };
  watcher.onDidChange(onChange);
  watcher.onDidCreate(onChange);
  watcher.onDidDelete(() => restart());
  return watcher;
}

function gitCommonDir(cwd: string): string | undefined {
  try {
    const out = cp
      .execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
        cwd,
        encoding: "utf8",
      })
      .trim();
    return out ? path.resolve(cwd, out) : undefined;
  } catch {
    return undefined;
  }
}

function listWorktrees(cwd: string): { path: string; branch: string | undefined }[] {
  let out: string;
  try {
    out = cp.execFileSync("git", ["worktree", "list", "--porcelain"], {
      cwd,
      encoding: "utf8",
    });
  } catch {
    return [];
  }
  return out
    .split("\n\n")
    .map((block) => {
      const lines = block.split("\n");
      if (lines.includes("bare") || lines.some((l) => l.startsWith("prunable"))) {
        return undefined;
      }
      const wt = lines.find((l) => l.startsWith("worktree "))?.slice(9);
      const branch = lines
        .find((l) => l.startsWith("branch "))
        ?.slice(7)
        .replace(/^refs\/heads\//, "");
      return wt ? { path: wt, branch } : undefined;
    })
    .filter((w) => w !== undefined);
}

function rootKey(root: string): string {
  return crypto.createHash("sha1").update(root).digest("hex").slice(0, 12);
}

interface Worktree {
  key: string;
  root: vscode.Uri;
  title: string | undefined;
  gitService: GitService;
  localPrManager: LocalPrManager;
  storageService: StorageService;
  changedFilesProvider: ChangedFilesProvider;
  commentController: ReviewCommentController;
  fileDecorationProvider: ReviewFileDecorationProvider;
  start(): Promise<void>;
  scheduleRefresh(): void;
  refreshNow(): Promise<void>;
  refreshActiveReview(): Promise<void>;
  reloadFromStorageNow(): Promise<void>;
  activateReview(review: LocalPr): Promise<void>;
  computeDiffUris(item: FileChangeItem): {
    left: vscode.Uri;
    right: vscode.Uri;
    title: string;
  };
  openDiffForItem(item: FileChangeItem, revealLine?: number): Promise<void>;
  relativePath(uri: vscode.Uri): string;
}

interface SessionHooks {
  gitFileContentProvider: GitFileContentProvider;
  controller: vscode.CommentController;
  refreshComments(): void;
  updateMarkContext(): void;
  updateActiveContext(): void;
}

function openWorktree(
  context: vscode.ExtensionContext,
  subs: vscode.Disposable[],
  target: ReviewTarget,
  hooks: SessionHooks,
): Worktree {
  const workspaceRoot = target.root;
  const rootUri = vscode.Uri.file(workspaceRoot);
  const key = rootKey(workspaceRoot);

  const gitService = new GitService(context, workspaceRoot);
  subs.push(gitService);

  const localPrManager = new LocalPrManager(gitService, workspaceRoot);
  const storageService = new StorageService(localPrManager);

  const changedFilesProvider = new ChangedFilesProvider(
    gitService,
    storageService,
    localPrManager,
    rootUri,
    target.base,
  );

  const reviewScm = vscode.scm.createSourceControl(
    "localPrReview",
    "Local Review",
    rootUri,
  );
  reviewScm.quickDiffProvider = {
    provideOriginalResource(uri) {
      if (uri.scheme !== "file") {
        return undefined;
      }
      const filePath = relativeToRoot(rootUri, uri);
      if (!changedFilesProvider.getAllFilePaths().includes(filePath)) {
        return undefined;
      }
      return vscode.Uri.parse(
        `git-local-review://${key}/${filePath}?snapshot=1`,
      );
    },
  };
  subs.push(reviewScm);
  hooks.gitFileContentProvider.addSource(key, {
    gitService,
    snapshot: (p) => changedFilesProvider.getReviewedSnapshotContent(p),
  });

  reviewScm.inputBox.visible = false;

  const commentController = new ReviewCommentController(
    storageService,
    context.globalStorageUri,
    hooks.controller,
    rootUri,
  );

  const fileDecorationProvider = new ReviewFileDecorationProvider(
    storageService,
    rootUri,
  );
  subs.push(
    vscode.window.registerFileDecorationProvider(fileDecorationProvider),
  );

  const syncReviewableFiles = () => {
    commentController.setReviewableFiles(
      changedFilesProvider.getAllFilePaths(),
    );
  };

  const refreshNow = async () => {
    await changedFilesProvider.refresh();
    syncReviewableFiles();
    hooks.updateMarkContext();
    fileDecorationProvider.refresh();
    hooks.gitFileContentProvider.refresh();
    hooks.updateActiveContext();
  };

  const refreshOutdated = async () => {
    await commentController.recomputeOutdated();
    hooks.refreshComments();
  };

  let loadedReviewId = localPrManager.getActiveReview()?.id;

  const refreshActiveReview = async () => {
    const currentBranch = await gitService.getCurrentBranch();
    if (!currentBranch) {
      return;
    }
    const { review } = await localPrManager.ensureReview(
      currentBranch,
      "branch",
    );
    await changedFilesProvider.refresh();
    syncReviewableFiles();
    fileDecorationProvider.refresh();
    if (review.id !== loadedReviewId) {
      loadedReviewId = review.id;
      await commentController.loadAllThreads(
        gitService,
        review.sourceBranch,
        review.targetBranch,
      );
    }
    await refreshOutdated();
  };

  const computeDiffUris = (item: FileChangeItem) => {
    const filePath = item.fileChange.filePath;
    const workingUri = vscode.Uri.joinPath(rootUri, filePath);
    const gitUri = (ref: string) =>
      vscode.Uri.parse(
        `git-local-review://${key}/${filePath}?ref=${encodeURIComponent(ref)}`,
      );
    const base = changedFilesProvider.getBaseRef() || "HEAD";

    if (item.fileChange.status === "deleted") {
      const emptyRight = vscode.Uri.parse(
        `git-local-review://${key}/${filePath}?empty=1`,
      );
      return {
        left: gitUri(base),
        right: emptyRight,
        title: `${filePath} (deleted)`,
      };
    }

    if (item.reviewedView) {
      const sha = changedFilesProvider.getReviewedSnapshotSha(filePath);
      const right = sha
        ? vscode.Uri.parse(
            `git-local-review://${key}/${filePath}?blob=${sha}`,
          )
        : workingUri;
      return {
        left: gitUri(base),
        right,
        title: `${filePath} (base ↔ reviewed)`,
      };
    }

    const left = vscode.Uri.parse(
      `git-local-review://${key}/${filePath}?snapshot=1`,
    );
    return {
      left,
      right: workingUri,
      title: `${filePath} (reviewed ↔ working)`,
    };
  };

  const revealLineInEditor = (uri: vscode.Uri, line: number) => {
    const target = uri.toString();
    const tryReveal = () => {
      const editor = vscode.window.visibleTextEditors.find(
        (e) => e.document.uri.toString() === target,
      );
      if (!editor) {
        return false;
      }
      const pos = new vscode.Position(line, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(
        new vscode.Range(pos, pos),
        vscode.TextEditorRevealType.InCenter,
      );
      return true;
    };
    if (!tryReveal()) {
      setTimeout(tryReveal, 120);
    }
  };

  const openDiffForItem = async (item: FileChangeItem, revealLine?: number) => {
    const filePath = item.fileChange.filePath;

    const { left, right, title } = computeDiffUris(item);

    hooks.gitFileContentProvider.refresh();
    await vscode.commands.executeCommand("vscode.diff", left, right, title);

    await commentController.placeThreadsInDiff(left, right, filePath);
    if (revealLine !== undefined) {
      revealLineInEditor(right, revealLine);
    }
  };

  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleRefresh = () => {
    if (!localPrManager.getActiveReview()) {
      return;
    }
    if (refreshTimer) {
      clearTimeout(refreshTimer);
    }
    refreshTimer = setTimeout(async () => {
      await changedFilesProvider.refresh();
      syncReviewableFiles();
      fileDecorationProvider.refresh();
      hooks.gitFileContentProvider.refresh();
      hooks.updateMarkContext();
      await refreshOutdated();
    }, 300);
  };

  const reloadFromStorageNow = async () => {
    localPrManager.reloadRegistry();
    const active = localPrManager.getActiveReview();
    if (active && active.id !== loadedReviewId) {
      loadedReviewId = active.id;
      await changedFilesProvider.refresh();
      syncReviewableFiles();
      await commentController.loadAllThreads(
        gitService,
        active.sourceBranch,
        active.targetBranch,
      );
      await refreshOutdated();
      fileDecorationProvider.refresh();
      return;
    }
    commentController.refreshThreadComments();
    syncReviewableFiles();
    await refreshOutdated();
    fileDecorationProvider.refresh();
    await changedFilesProvider.refresh();
    hooks.gitFileContentProvider.refresh();
  };
  let reloadTimer: ReturnType<typeof setTimeout> | undefined;
  subs.push({
    dispose: () => {
      clearTimeout(refreshTimer);
      clearTimeout(reloadTimer);
    },
  });
  const reloadFromStorage = () => {
    if (reloadTimer) {
      clearTimeout(reloadTimer);
    }
    reloadTimer = setTimeout(async () => {
      if (Date.now() - storageService.lastWriteAt < 1500) {
        return;
      }
      await reloadFromStorageNow();
    }, 300);
  };

  const activateReview = async (review: LocalPr) => {
    localPrManager.setActiveReview(review.id);
    loadedReviewId = review.id;
    await changedFilesProvider.refresh();
    syncReviewableFiles();
    hooks.refreshComments();
    await commentController.loadAllThreads(
      gitService,
      review.sourceBranch,
      review.targetBranch,
    );
    await refreshOutdated();
  };

  const start = async () => {
    const initialized = await gitService.initialize();
    if (!initialized) {
      vscode.window.showInformationMessage(
        "Local PR Review: No git repository found. Open a folder with a git repo.",
      );
    }

    if (!localPrManager.getActiveReview()) {
      const branch = await gitService.getCurrentBranch();
      if (branch) {
        await localPrManager.ensureReview(branch, "branch");
        await refreshActiveReview();
      }
    }

    if (initialized) {
      const activeReview = localPrManager.getActiveReview();
      if (activeReview) {
        await changedFilesProvider.refresh();
        syncReviewableFiles();
        await commentController.loadAllThreads(
          gitService,
          activeReview.sourceBranch,
          activeReview.targetBranch,
        );
        await refreshOutdated();
      }
    }

    subs.push(
      vscode.workspace.onDidSaveTextDocument((doc) => {
        if (isUnderRoot(rootUri, doc.uri)) {
          scheduleRefresh();
        }
      }),
      gitService.onDidChangeState(() => scheduleRefresh()),
      vscode.window.onDidChangeWindowState((e) => {
        if (e.focused) {
          scheduleRefresh();
        }
      }),
    );

    const commentsWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(
        workspaceRoot,
        ".vscode/local-reviews/**/comments.json",
      ),
    );
    subs.push(
      commentsWatcher,
      commentsWatcher.onDidChange(reloadFromStorage),
      commentsWatcher.onDidCreate(reloadFromStorage),
      commentsWatcher.onDidDelete(reloadFromStorage),
    );

    subs.push(
      gitService.onDidChangeBranch(async () => {
        const active = localPrManager.getActiveReview();
        if (!active) {
          return;
        }
        await refreshActiveReview();
      }),
    );
  };

  const relativePath = (uri: vscode.Uri): string => {
    if (uri.scheme === "file") {
      return relativeToRoot(rootUri, uri);
    }
    if (uri.scheme === "git") {
      return relativeToRoot(rootUri, vscode.Uri.file(uri.path));
    }
    const p = uri.path;
    return p.startsWith("/") ? p.slice(1) : p;
  };

  subs.push(
    changedFilesProvider,
    commentController,
    fileDecorationProvider,
    { dispose: () => localPrManager.dispose() },
  );

  return {
    key,
    root: rootUri,
    title: target.title,
    gitService,
    localPrManager,
    storageService,
    changedFilesProvider,
    commentController,
    fileDecorationProvider,
    start,
    scheduleRefresh,
    refreshNow,
    refreshActiveReview,
    reloadFromStorageNow,
    activateReview,
    computeDiffUris,
    openDiffForItem,
    relativePath,
  };
}

async function startSession(
  context: vscode.ExtensionContext,
  subs: vscode.Disposable[],
  plan: SessionPlan,
) {
  const gitFileContentProvider = new GitFileContentProvider();
  subs.push(
    vscode.workspace.registerFileSystemProvider(
      "git-local-review",
      gitFileContentProvider,
      { isReadonly: true, isCaseSensitive: true },
    ),
  );

  let worktrees: Worktree[] = [];
  const ownerOf = (uri: vscode.Uri): Worktree | undefined => {
    if (uri.scheme === "git-local-review") {
      return worktrees.find((w) => w.key === uri.authority);
    }
    const file = uri.scheme === "git" ? vscode.Uri.file(uri.path) : uri;
    if (file.scheme !== "file") {
      return undefined;
    }
    return worktrees
      .filter((w) => isUnderRoot(w.root, file))
      .sort((a, b) => b.root.fsPath.length - a.root.fsPath.length)[0];
  };
  const ownerOfRoot = (root: vscode.Uri | string) => {
    const fsPath = typeof root === "string" ? root : root.fsPath;
    return worktrees.find((w) => w.root.fsPath === fsPath);
  };
  const threadOwner = (thread: vscode.CommentThread) =>
    worktrees.find((w) => w.commentController.owns(thread)) ?? ownerOf(thread.uri);
  const commentOwner = (comment: vscode.Comment) =>
    worktrees.find((w) => w.commentController.findThreadForComment(comment));

  const controller = createReviewController(
    (document) => ownerOf(document.uri)?.commentController.commentingRanges(document) ?? [],
  );
  subs.push(controller);

  const updateMarkContext = () => {
    const ed = vscode.window.activeTextEditor;
    let ok = false;
    if (ed) {
      const uri = ed.document.uri;
      if (uri.scheme === "file") {
        const owner = ownerOf(uri);
        ok =
          !!owner &&
          owner.changedFilesProvider
            .getAllFilePaths()
            .includes(relativeToRoot(owner.root, uri));
      } else if (
        uri.scheme === "git-local-review" &&
        new URLSearchParams(uri.query).get("snapshot")
      ) {
        ok = true;
      }
    }
    vscode.commands.executeCommand(
      "setContext",
      "localPrReview.canMarkReviewed",
      ok,
    );
  };
  const updateActiveContext = () => {
    vscode.commands.executeCommand(
      "setContext",
      "localPrReview.active",
      worktrees.some((w) => !!w.localPrManager.getActiveReview()),
    );
  };

  const entries = plan.targets
    .filter((t, i) => plan.targets.findIndex((o) => o.root === t.root) === i)
    .map((target) => ({
      target,
      key: rootKey(target.root),
      title: target.title ?? path.basename(target.root),
      worktree: fs.existsSync(target.root)
        ? openWorktree(context, subs, target, {
            gitFileContentProvider,
            controller,
            refreshComments: () => localCommentsProvider.refresh(),
            updateMarkContext,
            updateActiveContext,
          })
        : undefined,
    }));
  worktrees = entries.flatMap((e) => (e.worktree ? [e.worktree] : []));
  const primary = worktrees[0];
  updateActiveContext();

  const changesTree = new ChangesTree(
    entries.map((e) => ({
      key: e.key,
      title: e.title,
      path: e.target.root,
      files: e.worktree?.changedFilesProvider,
    })),
    plan.stacked,
  );
  const localPrsProvider = primary && new LocalPrsProvider(primary.localPrManager);
  const localCommentsProvider = new LocalCommentsProvider(
    entries.map((e) => ({
      key: e.key,
      title: e.title,
      root: vscode.Uri.file(e.target.root),
      storage: e.worktree?.storageService,
    })),
    plan.stacked,
  );

  try {
    if (primary) {
      const localReviewTool = new LocalReviewTool(
        primary.gitService,
        primary.localPrManager,
        primary.storageService,
      );
      subs.push(
        vscode.lm.registerTool("localPrReview_getComments", localReviewTool),
      );
    }
  } catch {
  }


  const changedFilesTreeView = vscode.window.createTreeView(
    "localPrReview.changedFiles",
    {
      treeDataProvider: changesTree,
      manageCheckboxStateManually: true,
      showCollapseAll: true,
    },
  );
  changedFilesTreeView.onDidChangeCheckboxState(async (e) => {
    for (const [item, state] of e.items) {
      if (item instanceof FileChangeItem) {
        await ownerOfRoot(item.root)?.changedFilesProvider.setFileReviewed(
          item.fileChange.filePath,
          state === vscode.TreeItemCheckboxState.Checked,
        );
      }
    }
    changesTree.fireChange();
  });

  const updateBadge = () => {
    const n = changesTree.toReviewCount();
    changedFilesTreeView.badge =
      n > 0
        ? { value: n, tooltip: `${n} file${n === 1 ? "" : "s"} to review` }
        : undefined;
    const override = plan.stacked
      ? undefined
      : primary?.localPrManager.getBaseOverride();
    changedFilesTreeView.description =
      [plan.header, override && `base: ${override}`]
        .filter(Boolean)
        .join(" · ") || undefined;
  };
  changesTree.onDidChangeTreeData(() => updateBadge());

  const localCommentsTreeView = vscode.window.createTreeView(
    "localPrReview.localComments",
    {
      treeDataProvider: localCommentsProvider,
      showCollapseAll: true,
    },
  );
  if (plan.stacked) {
    localCommentsTreeView.description = plan.header;
  }
  subs.push(changedFilesTreeView, localCommentsTreeView);

  await Promise.all(worktrees.map((w) => w.start()));

  subs.push(
    vscode.window.onDidChangeActiveTextEditor(() => updateMarkContext()),
    vscode.window.onDidChangeTextEditorSelection(() => updateMarkContext()),
    changedFilesTreeView.onDidChangeVisibility((e) => {
      if (e.visible) {
        worktrees.forEach((w) => w.scheduleRefresh());
      }
    }),
  );
  updateMarkContext();


  subs.push(
    vscode.commands.registerCommand("localPrReview.createReview", async () => {
      await Promise.all(worktrees.map((w) => w.refreshActiveReview()));
    }),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.activateReview",
      async (item: LocalPrItem) => {
        await primary?.activateReview(item.review);
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.deleteReview",
      async (item: LocalPrItem) => {
        if (!primary) {
          return;
        }
        const answer = await vscode.window.showWarningMessage(
          `Delete review "${item.review.targetBranch} -> ${item.review.sourceBranch}"? This will also delete all comments.`,
          { modal: true },
          "Delete",
        );
        if (answer === "Delete") {
          primary.localPrManager.deleteReview(item.review.id);
          primary.changedFilesProvider.clear();
          primary.commentController.setReviewableFiles([]);
          localCommentsProvider.refresh();
          await primary.commentController.loadAllThreads();
        }
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.refresh", async () => {
      await Promise.all(worktrees.map((w) => w.reloadFromStorageNow()));
    }),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.expandAll", async () => {
      const items = changesTree.getAllExpandableItems();
      for (const item of items) {
        try {
          await changedFilesTreeView.reveal(item, {
            expand: true,
            select: false,
            focus: false,
          });
        } catch {
        }
      }
    }),
  );

  const worktreesOf = (section: unknown): Worktree[] => {
    if (section instanceof SectionItem) {
      const files = changesTree.ownerOf(section);
      return worktrees.filter((w) => w.changedFilesProvider === files);
    }
    return worktrees;
  };

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.markChangeReviewed",
      async (uri: vscode.Uri, changes: any[], index: number) => {
        if (!uri || !changes?.[index]) {
          return;
        }
        const owner = ownerOf(uri);
        if (!owner) {
          return;
        }
        const filePath = owner.relativePath(uri);
        const line =
          changes[index].modifiedStartLineNumber ??
          changes[index].originalStartLineNumber ??
          1;
        await owner.changedFilesProvider.markHunkAtLine(filePath, line);
        await owner.refreshNow();
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.markReviewedAtCursor",
      async () => {
        const ed = vscode.window.activeTextEditor;
        if (!ed) {
          return;
        }
        const uri = ed.document.uri;
        const owner = ownerOf(uri);
        if (!owner) {
          return;
        }
        const sel = ed.selection;
        let filePath: string;
        let side: "new" | "old";
        if (uri.scheme === "file") {
          filePath = relativeToRoot(owner.root, uri);
          if (!owner.changedFilesProvider.getAllFilePaths().includes(filePath)) {
            return;
          }
          side = "new";
        } else if (
          uri.scheme === "git-local-review" &&
          new URLSearchParams(uri.query).get("snapshot")
        ) {
          filePath = uri.path.startsWith("/") ? uri.path.slice(1) : uri.path;
          side = "old";
        } else {
          return;
        }
        if (sel.isEmpty) {
          await owner.changedFilesProvider.markHunkAtLine(
            filePath,
            sel.active.line + 1,
            side,
          );
        } else {
          await owner.changedFilesProvider.markHunksInRange(
            filePath,
            sel.start.line + 1,
            sel.end.line + 1,
            side,
          );
        }
        await owner.refreshNow();
        if (sel.isEmpty) {
          await vscode.commands.executeCommand(
            "workbench.action.compareEditor.nextChange",
          );
        }
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.markSelectedFileReviewed",
      async () => {
        const items = changedFilesTreeView.selection.filter(
          (i): i is FileChangeItem => i instanceof FileChangeItem,
        );
        const touched = new Set<Worktree>();
        for (const item of items) {
          const owner = ownerOfRoot(item.root);
          if (!owner) {
            continue;
          }
          await owner.changedFilesProvider.setFileReviewed(
            item.fileChange.filePath,
            true,
          );
          touched.add(owner);
        }
        for (const owner of touched) {
          await owner.refreshNow();
        }
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.unreviewAll",
      async (section?: SectionItem) => {
        const targets = worktreesOf(section);
        const n = targets.reduce(
          (sum, w) => sum + w.changedFilesProvider.reviewedCount(),
          0,
        );
        if (n === 0) {
          return;
        }
        const ok = await vscode.window.showWarningMessage(
          `Unmark all ${n} reviewed file${n === 1 ? "" : "s"}?`,
          { modal: true },
          "Unmark all",
        );
        if (ok !== "Unmark all") {
          return;
        }
        for (const w of targets) {
          w.changedFilesProvider.unreviewAll();
          w.fileDecorationProvider.refresh();
        }
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.reviewAll",
      async (section?: SectionItem) => {
        const targets = worktreesOf(section);
        const n = targets.reduce(
          (sum, w) => sum + w.changedFilesProvider.toReviewCount(),
          0,
        );
        if (n === 0) {
          return;
        }
        const ok = await vscode.window.showWarningMessage(
          `Mark all ${n} file${n === 1 ? "" : "s"} as reviewed?`,
          { modal: true },
          "Mark all reviewed",
        );
        if (ok !== "Mark all reviewed") {
          return;
        }
        for (const w of targets) {
          await w.changedFilesProvider.reviewAll();
          await w.refreshNow();
        }
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.markFileNotReviewed",
      async (item: FileChangeItem) => {
        if (!item?.fileChange) {
          return;
        }
        const owner = ownerOfRoot(item.root);
        if (!owner) {
          return;
        }
        await owner.changedFilesProvider.setFileReviewed(
          item.fileChange.filePath,
          false,
        );
        await owner.refreshNow();
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.setReviewBase", async () => {
      if (plan.stacked) {
        vscode.window.showInformationMessage(
          "Local Review: in a stack, each worktree diffs against the base its stack file names.",
        );
        return;
      }
      if (!primary || !primary.localPrManager.getActiveReview()) {
        vscode.window.showInformationMessage(
          "Local Review: no active review yet.",
        );
        return;
      }
      const { gitService, localPrManager } = primary;
      const current = localPrManager.getBaseOverride();
      const [branches, currentBranch] = await Promise.all([
        gitService.getBranches(true),
        gitService.getCurrentBranch(),
      ]);
      const AUTO = "$(sparkle) Auto (merge-base vs train)";
      const CUSTOM = "$(edit) Enter a ref manually…";
      const tag = (cond: boolean) => (cond ? "current" : undefined);
      const items: vscode.QuickPickItem[] = [
        { label: AUTO, description: tag(!current) },
        { label: "", kind: vscode.QuickPickItemKind.Separator },
        ...branches
          .filter((b) => b !== currentBranch)
          .map((b) => ({ label: b, description: tag(b === current) })),
        { label: "", kind: vscode.QuickPickItemKind.Separator },
        { label: CUSTOM },
      ];
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder: "Base to diff this branch against",
      });
      if (!picked) {
        return;
      }

      let next: string | undefined;
      if (picked.label === AUTO) {
        next = undefined;
      } else if (picked.label === CUSTOM) {
        const entered = await vscode.window.showInputBox({
          prompt:
            "Base ref (branch, tag, or commit) to diff against — empty to auto-detect",
          value: current ?? "",
        });
        if (entered === undefined) {
          return;
        }
        next = entered.trim() || undefined;
      } else {
        next = picked.label;
      }

      localPrManager.setBaseOverride(next);
      await primary.refreshNow();
    }),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.openFile",
      async (item: FileChangeItem) => {
        const fileUri = vscode.Uri.joinPath(
          item.root,
          item.fileChange.filePath,
        );
        await vscode.window.showTextDocument(fileUri);
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.openDiff",
      async (item: FileChangeItem) => {
        await ownerOfRoot(item.root)?.openDiffForItem(item);
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.openReviewDiff",
      async (filePath: string) => {
        for (const w of worktrees) {
          const item = w.changedFilesProvider.findFileItem(filePath);
          if (item) {
            await w.openDiffForItem(item);
            return;
          }
        }
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.openCommentInDiff",
      async (arg: {
        root: string;
        filePath: string;
        startLine: number;
        before?: boolean;
        anchor?: string;
      }) => {
        const owner = ownerOfRoot(arg.root);
        if (!owner) {
          return;
        }
        const item = owner.changedFilesProvider.findFileItem(arg.filePath);
        if (item) {
          await owner.openDiffForItem(item, arg.startLine);
          if (arg.anchor) {
            const anchor = arg.anchor;
            if (!(await owner.commentController.revealBeforeAnchor(anchor))) {
              setTimeout(() => {
                void owner.commentController.revealBeforeAnchor(anchor);
              }, 200);
            }
          }
          return;
        }
        const fileUri = vscode.Uri.joinPath(owner.root, arg.filePath);
        const pos = new vscode.Position(arg.startLine, 0);
        await vscode.window.showTextDocument(fileUri, {
          selection: new vscode.Range(pos, pos),
        });
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.addComment",
      (reply: vscode.CommentReply) => {
        try {
          const thread = reply.thread;
          const owner = threadOwner(thread);
          if (!owner) {
            throw new Error("the file is in no worktree under review");
          }
          const filePath = owner.relativePath(thread.uri);

          if (thread.comments.length === 0) {
            owner.commentController.createThread(
              thread.uri,
              thread.range!,
              reply.text,
              filePath,
              thread,
            );
          } else {
            owner.commentController.addReply(thread, reply.text);
          }
          localCommentsProvider.refresh();
          owner.fileDecorationProvider.refresh();
          changesTree.fireChange();
        } catch (err: any) {
          vscode.window.showErrorMessage(
            `Failed to add comment: ${err.message}`,
          );
        }
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.saveComment",
      (reply: vscode.CommentReply) => {
        try {
          const thread = reply.thread;
          const owner = threadOwner(thread);
          if (!owner) {
            throw new Error("the file is in no worktree under review");
          }
          const filePath = owner.relativePath(thread.uri);

          if (thread.comments.length === 0) {
            owner.commentController.createThread(
              thread.uri,
              thread.range!,
              reply.text,
              filePath,
              thread,
            );
          } else {
            owner.commentController.addReply(thread, reply.text);
          }
          localCommentsProvider.refresh();
          owner.fileDecorationProvider.refresh();
          changesTree.fireChange();
        } catch (err: any) {
          vscode.window.showErrorMessage(
            `Failed to save comment: ${err.message}`,
          );
        }
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.cancelComment",
      (reply: vscode.CommentReply) => {
        if (reply.thread.comments.length === 0) {
          reply.thread.dispose();
        }
      },
    ),
  );

  const refreshNavViews = () => {
    localCommentsProvider.refresh();
    worktrees.forEach((w) => w.fileDecorationProvider.refresh());
    changesTree.fireChange();
  };
  const threadOf = (arg: vscode.CommentThread | CommentNavItem) => {
    const owner =
      arg instanceof CommentNavItem ? ownerOfRoot(arg.root) : threadOwner(arg);
    const threadId =
      arg instanceof CommentNavItem
        ? arg.threadId
        : owner?.commentController.threadIdOf(arg);
    return owner && threadId ? { owner, threadId } : undefined;
  };
  const stageActions: [string, ThreadStage, ApplyRequest?][] = [
    ["localPrReview.applyAndClose", "claude", "apply-close"],
    ["localPrReview.apply", "claude", "apply"],
    ["localPrReview.later", "later"],
    ["localPrReview.discard", "closed"],
    ["localPrReview.undo", "todo"],
    ["localPrReview.reopen", "todo"],
  ];
  for (const [command, stage, request] of stageActions) {
    subs.push(
      vscode.commands.registerCommand(
        command,
        (arg: vscode.CommentThread | CommentNavItem) => {
          const found = threadOf(arg);
          if (!found) {
            return;
          }
          found.owner.commentController.moveThreadById(found.threadId, stage, request);
          refreshNavViews();
        },
      ),
    );
  }

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.replyComment",
      async (item: CommentNavItem) => {
        const owner = item?.threadId ? ownerOfRoot(item.root) : undefined;
        if (!owner) {
          return;
        }
        const text = await vscode.window.showInputBox({
          prompt: "Reply",
          placeHolder: "e.g. apply this, but use camelCase",
          ignoreFocusOut: true,
        });
        if (text && text.trim()) {
          owner.commentController.replyToThreadById(item.threadId, text.trim());
          refreshNavViews();
        }
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.stepThrough", async () => {
      await runStepThrough(
        worktrees.map((w) => ({
          root: w.root,
          title: w.title,
          storageService: w.storageService,
          commentController: w.commentController,
        })),
        refreshNavViews,
        os.userInfo().username,
      );
    }),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.editComment",
      (comment: vscode.Comment) => {
        commentOwner(comment)?.commentController.startEdit(comment);
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.saveEdit",
      (comment: vscode.Comment) => {
        const owner = commentOwner(comment);
        if (!owner) {
          return;
        }
        owner.commentController.saveEdit(comment);
        localCommentsProvider.refresh();
        owner.fileDecorationProvider.refresh();
        changesTree.fireChange();
      },
    ),
    vscode.commands.registerCommand(
      "localPrReview.cancelEdit",
      (comment: vscode.Comment) => {
        commentOwner(comment)?.commentController.cancelEdit(comment);
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.deleteComment",
      (comment: vscode.Comment & { thread?: vscode.CommentThread }) => {
        const owner = comment.thread
          ? threadOwner(comment.thread)
          : commentOwner(comment);
        const thread =
          comment.thread || owner?.commentController.findThreadForComment(comment);
        if (!owner || !thread) {
          return;
        }

        vscode.window
          .showWarningMessage("Delete this comment?", { modal: true }, "Delete")
          .then((answer) => {
            if (answer === "Delete") {
              owner.commentController.deleteComment(thread, comment);
              localCommentsProvider.refresh();
              owner.fileDecorationProvider.refresh();
              changesTree.fireChange();
            }
          });
      },
    ),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.refreshPrs", () => {
      localPrsProvider?.refresh();
    }),
  );

  subs.push(
    vscode.commands.registerCommand("localPrReview.openAllDiffs", async () => {
      const allFiles = changesTree.getAllFileItems();
      if (allFiles.length === 0) {
        vscode.window.showInformationMessage(
          "No changed files to show. Select branches first.",
        );
        return;
      }

      const resources = allFiles.flatMap((item) => {
        const owner = ownerOfRoot(item.root);
        if (!owner) {
          return [];
        }
        const { left, right } = owner.computeDiffUris(item);
        return [[left, right, undefined] as [vscode.Uri, vscode.Uri, undefined]];
      });

      try {
        await vscode.commands.executeCommand(
          "vscode.changes",
          plan.stacked ? `Review: ${plan.header}` : "Review: branch vs base",
          resources,
        );
      } catch (err: any) {
        const msg = err?.message ?? String(err);
        vscode.window.showErrorMessage(`Multi-diff editor failed: ${msg}`);
      }
    }),
  );

  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.suggestChange",
      async (reply: vscode.CommentReply) => {
        try {
          const thread = reply.thread;
          const range = thread.range;
          if (!range) {
            vscode.window.showWarningMessage(
              "Please select a line range in the diff to suggest a change.",
            );
            return;
          }
          const owner = threadOwner(thread);
          if (!owner) {
            throw new Error("the file is in no worktree under review");
          }
          const doc = await vscode.workspace.openTextDocument(thread.uri);
          const filePath = owner.relativePath(thread.uri);

          const normalizedRange = new vscode.Range(
            range.start.line,
            0,
            range.end.line,
            doc.lineAt(range.end.line).text.length,
          );
          const originalCode = doc.getText(normalizedRange);

          const commentBody = await SuggestChangePanel.show(
            context.extensionUri,
            originalCode,
            filePath,
          );

          if (commentBody === undefined) {
            if (thread.comments.length === 0) {
              thread.dispose();
            }
            return;
          }

          if (thread.comments.length === 0) {
            owner.commentController.createThread(
              thread.uri,
              range,
              commentBody,
              filePath,
            );
            thread.dispose();
          } else {
            owner.commentController.addReply(thread, commentBody);
          }
          localCommentsProvider.refresh();
          owner.fileDecorationProvider.refresh();
          changesTree.fireChange();
        } catch (err: any) {
          vscode.window.showErrorMessage(
            `Failed to add suggestion: ${err.message}`,
          );
        }
      },
    ),
  );

  subs.push(
    changesTree,
    localCommentsProvider,
    gitFileContentProvider,
    ...(localPrsProvider ? [localPrsProvider] : []),
  );
}

export function deactivate() {}
