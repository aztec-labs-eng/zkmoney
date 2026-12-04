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
  StackFile,
  parseStack,
  readStacks,
  stacksDir,
  worktreeTitle,
} from "./stack";

// workspaceState key of the worktree under review. Absent means the window's folder.
const REVIEW_ROOT_KEY = "localPrReview.reviewRoot";
// workspaceState key of the stack file under review. While it is set and the file
// parses, the panel reviews that stack instead of one worktree.
const REVIEW_STACK_KEY = "localPrReview.reviewStack";

/** A worktree to review. In a stack, `title` names it and `base` is the ref its PR diffs against. */
interface ReviewTarget {
  root: string;
  title?: string;
  base?: string;
}

/** What a session reviews: one worktree, or a stack of them in stack order. `header` names it in the panel. */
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

  // Everything that reads a review root lives in one session. Switching the
  // worktree or stack disposes the session and starts a new one. Starts run one at
  // a time, so a session registers its commands only after the last one ended.
  let session: vscode.Disposable[] = [];
  const endSession = () => {
    vscode.Disposable.from(...session).dispose();
    session = [];
  };
  // What the running session reviews: a stack file, or one worktree's root.
  let reviewing: { stack?: string; root?: string } = {};
  let starting: Promise<void> = Promise.resolve();
  const start = () => {
    starting = starting.then(async () => {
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
            header: `stack: ${stack.umbrella}`,
          });
          session.push(watchStack(stackFile, stack, start));
          return;
        }
      }
      const saved = context.workspaceState.get<string>(REVIEW_ROOT_KEY);
      const root = saved && fs.existsSync(saved) ? vscode.Uri.file(saved) : folder;
      reviewing = { root: root.fsPath };
      const label = root.fsPath === folder.fsPath ? undefined : path.basename(root.fsPath);
      await startSession(context, session, {
        targets: [{ root: root.fsPath }],
        stacked: false,
        header: label && `worktree: ${label}`,
      });
    });
    return starting;
  };

  // Whether the session already reviews `choice`. A saved stack that failed to load
  // still counts against picking the worktree the session fell back to.
  const isCurrent = (choice: { stack?: string; root?: string }) =>
    choice.stack
      ? choice.stack === reviewing.stack
      : choice.root === reviewing.root &&
        !context.workspaceState.get<string>(REVIEW_STACK_KEY);
  // Review a stack file or one worktree from now on, and restart the session on it.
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

  context.subscriptions.push(
    vscode.commands.registerCommand("localPrReview.setReviewWorktree", async () => {
      const picked = await vscode.window.showQuickPick(
        worktreePicks(folder.fsPath, reviewing.root),
        { placeHolder: "Worktree to review", matchOnDetail: true },
      );
      if (!picked || isCurrent(picked)) {
        return;
      }
      await switchTo(picked);
    }),
    vscode.commands.registerCommand("localPrReview.reviewStack", async () => {
      const commonDir = gitCommonDir(folder.fsPath);
      const stacks = commonDir ? readStacks(stacksDir(commonDir)) : [];
      const items: (vscode.QuickPickItem & {
        stack?: string;
        root?: string;
        error?: string;
      })[] = [
        ...(stacks.length > 0
          ? [{ label: "Stacks", kind: vscode.QuickPickItemKind.Separator }]
          : []),
        ...stacks.map(({ file, stack, error }) => {
          if (!stack) {
            return {
              label: `$(warning) ${path.basename(file)}`,
              description: `unreadable: ${error}`,
              detail: file,
              error,
            };
          }
          const n = stack.worktrees.length;
          return {
            label: `$(layers) ${stack.umbrella}`,
            description: [
              stack.title,
              `${n} PR${n === 1 ? "" : "s"}`,
              file === reviewing.stack ? "current" : undefined,
            ]
              .filter(Boolean)
              .join(" · "),
            detail: file,
            stack: file,
          };
        }),
        { label: "Single worktree", kind: vscode.QuickPickItemKind.Separator },
        ...worktreePicks(folder.fsPath, reviewing.root),
      ];
      const picked = await vscode.window.showQuickPick(items, {
        placeHolder:
          stacks.length > 0
            ? "Stack or worktree to review"
            : "No review stacks yet: start-review writes them. Pick a worktree to review.",
        matchOnDescription: true,
        matchOnDetail: true,
      });
      if (!picked) {
        return;
      }
      if (picked.error) {
        vscode.window.showErrorMessage(
          `Local Review: cannot read ${picked.detail}: ${picked.error}`,
        );
        return;
      }
      if (isCurrent(picked)) {
        return;
      }
      await switchTo(picked);
    }),
    { dispose: endSession },
  );

  await start();
}

/** Closes the editors on `git-local-review` documents. After a switch their worktree can be out of the session, and they would show nothing. */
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

/** Restarts the session when the stack file under review changes its worktrees, or goes away. */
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
      return; // mid-write; the next change event reads the whole file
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

/** The git directory that every worktree of the repository at `cwd` shares. */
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

/** Picks for the window's folder and every other worktree of its repository. `current` is the root under review in single-worktree mode. */
function worktreePicks(
  folder: string,
  current: string | undefined,
): (vscode.QuickPickItem & { root: string })[] {
  return [
    {
      label: "$(window) This window",
      description: folder === current ? "current" : undefined,
      detail: folder,
      root: folder,
    },
    ...listWorktrees(folder)
      .filter((w) => w.path !== folder)
      .map((w) => ({
        label: path.basename(w.path),
        description: [w.branch, w.path === current ? "current" : undefined]
          .filter(Boolean)
          .join(" · "),
        detail: w.path,
        root: w.path,
      })),
  ];
}

/** The worktrees of the repository at `cwd`, from `git worktree list --porcelain`. A bare or prunable entry has no working tree to review. */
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

/** The URI authority of a worktree's `git-local-review` documents: stable per path, so a restored editor finds its worktree again. */
function rootKey(root: string): string {
  return crypto.createHash("sha1").update(root).digest("hex").slice(0, 12);
}

/** One worktree under review: its git, storage, threads, and its half of the views. */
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
  /** Connects to git, loads the review and starts the watchers. */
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
  /** The root-relative path of a document of this worktree. */
  relativePath(uri: vscode.Uri): string;
}

/** What the session shares with its worktrees. */
interface SessionHooks {
  gitFileContentProvider: GitFileContentProvider;
  controller: vscode.CommentController;
  refreshComments(): void;
  updateMarkContext(): void;
  updateActiveContext(): void;
}

/**
 * Opens one worktree for review. The session owns the views and the commands, and
 * routes each to the worktree it concerns.
 */
function openWorktree(
  context: vscode.ExtensionContext,
  subs: vscode.Disposable[],
  target: ReviewTarget,
  hooks: SessionHooks,
): Worktree {
  const workspaceRoot = target.root;
  const rootUri = vscode.Uri.file(workspaceRoot);
  const key = rootKey(workspaceRoot);

  // Initialize git service
  const gitService = new GitService(context, workspaceRoot);
  subs.push(gitService);

  // Initialize services (will work once git is ready)
  const localPrManager = new LocalPrManager(gitService, workspaceRoot);
  const storageService = new StorageService(localPrManager);

  const changedFilesProvider = new ChangedFilesProvider(
    gitService,
    storageService,
    localPrManager,
    rootUri,
    target.base,
  );

  // Quick-diff gutter for review: a file's "original" is its reviewed snapshot R,
  // so the editor shows change bars vs what you've already reviewed, and the
  // scm/change/title "Mark reviewed" action (below) folds a hunk into R — like
  // git's per-hunk Stage Change, but in our own snapshot (immune to the index).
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
      // A stable per-path URI whose CONTENT is the current snapshot — so firing
      // the content provider's change event (in refreshNow) makes the gutter
      // recompute after a hunk is marked, without changing the URI.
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

  // The SourceControl exists ONLY to host the quickDiffProvider above — the gutter
  // change-bars vs the reviewed snapshot, and the per-hunk `scm/change/title`
  // "Mark reviewed" action (both keyed off the matching `?snapshot=1` original URI +
  // the `localPrReview.active` context, NOT off resource state). So we register NO
  // resource groups and hide the input box: the provider contributes nothing to the
  // Source Control view. The dedicated "Changed Files" tree is the file list; a second
  // SCM provider mirroring the same files was redundant clutter.
  reviewScm.inputBox.visible = false;

  // Initialize comment controller
  const commentController = new ReviewCommentController(
    storageService,
    context.globalStorageUri,
    hooks.controller,
    rootUri,
  );

  // Initialize file decoration provider (shows to-do comment badges in explorer)
  const fileDecorationProvider = new ReviewFileDecorationProvider(
    storageService,
    rootUri,
  );
  subs.push(
    vscode.window.registerFileDecorationProvider(fileDecorationProvider),
  );

  // Sync the list of reviewable file paths so comments work on working-tree files
  const syncReviewableFiles = () => {
    commentController.setReviewableFiles(
      changedFilesProvider.getAllFilePaths(),
    );
  };

  // Immediate (non-debounced) refresh after a UI-triggered git mutation.
  const refreshNow = async () => {
    await changedFilesProvider.refresh();
    syncReviewableFiles();
    hooks.updateMarkContext();
    fileDecorationProvider.refresh();
    hooks.gitFileContentProvider.refresh();
    hooks.updateActiveContext();
  };

  // Re-evaluate which threads have drifted from their anchor snapshot (reads the
  // working files), then refresh the navigator so its "outdated" tags update.
  const refreshOutdated = async () => {
    await commentController.recomputeOutdated();
    hooks.refreshComments();
  };

  // Tracks which review's threads are currently materialized in the comment
  // controller, so a pure mode toggle (same review) doesn't needlessly reload
  // them, while a branch switch / new / externally-created review does.
  let loadedReviewId = localPrManager.getActiveReview()?.id;

  // Ensure a review exists for the current branch and refresh the file tree (always
  // whole-branch vs merge-base). Threads reload only when the active review actually
  // changed (first creation or a branch switch).
  const refreshActiveReview = async () => {
    const currentBranch = await gitService.getCurrentBranch();
    if (!currentBranch) {
      // Git not ready yet, or a detached HEAD mid-operation. Bail rather than
      // key a review on the literal 'HEAD' — that forks a second, empty review
      // and orphans this branch's comments. We retry on the next event.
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

  // Compute the left/right diff URIs for a changed file. The two sections open
  // complementary halves of base ↔ working (together they cover the whole change):
  //   To Review copy:  reviewed snapshot ↔ working  — what's left to review.
  //   Reviewed copy:   base ↔ reviewed snapshot     — what you've already blessed.
  const computeDiffUris = (item: FileChangeItem) => {
    const filePath = item.fileChange.filePath;
    const workingUri = vscode.Uri.joinPath(rootUri, filePath);
    const gitUri = (ref: string) =>
      vscode.Uri.parse(
        `git-local-review://${key}/${filePath}?ref=${encodeURIComponent(ref)}`,
      );
    const base = changedFilesProvider.getBaseRef() || "HEAD";

    // A deleted file has no working-tree side, so both copies collapse to one view:
    // base content on the left, an empty right pane, so it reads as fully removed.
    // Using workingUri as the modified side (as the other branches do) would point
    // VS Code at a path that no longer exists on disk — the "file not found" error.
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

    // Reviewed copy: base ↔ the blessed snapshot blob. For a fully-reviewed file the
    // snapshot equals working, so this is the whole approved diff; for a partial it's
    // just the blessed part. Falls back to base ↔ working if there's no snapshot blob.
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

    // To Review copy: left = the reviewed snapshot, right = working. We use the SAME
    // `?snapshot=1` uri the QuickDiffProvider returns as the original, so VS Code
    // recognizes the diff as a quick-diff and overlays the `scm/change/title`
    // "Mark reviewed" action on each hunk — the staged/unstaged-style full diff with
    // per-hunk buttons. The snapshot content shrinks the diff as you mark.
    const left = vscode.Uri.parse(
      `git-local-review://${key}/${filePath}?snapshot=1`,
    );
    return {
      left,
      right: workingUri,
      title: `${filePath} (reviewed ↔ working)`,
    };
  };

  // Scroll a just-opened diff to a comment's line and place the cursor there.
  // The right (modified) side may take a tick to become visible after the diff
  // opens, so we try now and retry once shortly after.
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

  // Open a changed file's diff for the current mode, loading its comment threads.
  // Optionally reveal a specific line (used when jumping from the Comments
  // navigator). Shared by the openDiff and openCommentInDiff commands.
  const openDiffForItem = async (item: FileChangeItem, revealLine?: number) => {
    const filePath = item.fileChange.filePath;

    const { left, right, title } = computeDiffUris(item);

    // Invalidate any stale cached content (the :0 index ref is mutable).
    hooks.gitFileContentProvider.refresh();
    await vscode.commands.executeCommand("vscode.diff", left, right, title);

    // Content-position comments across both panes: each lands on whichever pane
    // holds its anchor code (right/newer wins), never at a stored line that doesn't
    // map onto a snapshot/base pane.
    await commentController.placeThreadsInDiff(left, right, filePath);
    if (revealLine !== undefined) {
      revealLineInEditor(right, revealLine);
    }
  };

  // Debounced refresh of the file tree. Both modes reflect the working tree, so we
  // refresh on save and on any git state change (staging/unstaging, new commits).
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
      // A save/git change may have edited code under a comment — re-check drift.
      await refreshOutdated();
    }, 300);
  };

  // React to EXTERNAL changes to the comments store — e.g. a tool replying
  // from a terminal. Without this, the in-memory thread instances and
  // the file counters go stale, and the two diff-side copies of a thread
  // diverge (one shows the reply, the other doesn't). Our own writes are
  // skipped via storageService.lastWriteAt so typing a comment doesn't flicker.
  const reloadFromStorageNow = async () => {
    // An external tool may have created or switched
    // the active review in registry.json, which we hold in memory; re-read it
    // so loadComments() targets the right review.
    localPrManager.reloadRegistry();
    const active = localPrManager.getActiveReview();
    if (active && active.id !== loadedReviewId) {
      // A different review just became active externally — do the full
      // startup-style load (rebuild the file tree and all threads) rather
      // than an in-place refresh of the previous review's instances.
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
    // Update every open thread instance in place (keeps both diff sides,
    // incl. a staged diff's index side, without dispose/recreate).
    commentController.refreshThreadComments();
    syncReviewableFiles();
    // An external write may have changed code or set
    // `applied` — re-check drift so threads flip to Outdated + show the original.
    await refreshOutdated();
    fileDecorationProvider.refresh();
    // Re-read the Reviewed marks too: starting a fresh review clears them in
    // registry.json, and the files view holds its own copy.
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

  // Make `review` the active one (click on Local PR).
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
    // Initialize git asynchronously (after tree views are registered)
    const initialized = await gitService.initialize();
    if (!initialized) {
      vscode.window.showInformationMessage(
        "Local PR Review: No git repository found. Open a folder with a git repo.",
      );
    }

    // Auto-start a review on a fresh worktree so the panel isn't empty next to a
    // Source Control full of changes. If a review for this branch already exists
    // (just not active), ensureReview activates it in its saved mode; a brand-new
    // one defaults to 'uncommitted'. Either way we apply that review's own mode, so
    // this never flips the mode the user picked. Skipped silently if the branch
    // isn't resolvable yet (e.g. detached HEAD mid-operation).
    if (!localPrManager.getActiveReview()) {
      const branch = await gitService.getCurrentBranch();
      if (branch) {
        await localPrManager.ensureReview(branch, "branch");
        await refreshActiveReview();
      }
    }

    // Load active review on startup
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
      // Re-scan when you return to VS Code. External edits (tools in a terminal, git
      // commands) don't fire onDidSaveTextDocument, so without this the changeset +
      // "to review" badge stay stale until the git extension happens to refresh
      // (usually on focus) — this makes it deterministic.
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

    // Re-key the active review to the new branch when the user switches branches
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
    // VS Code's `git:` document (native diff index/HEAD pane): its path is the
    // absolute fs path, so resolve it relative to the root.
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
  // Register custom URI scheme for git file content. One provider serves every
  // worktree, by the worktree key in the URI authority.
  const gitFileContentProvider = new GitFileContentProvider();
  subs.push(
    vscode.workspace.registerFileSystemProvider(
      "git-local-review",
      gitFileContentProvider,
      { isReadonly: true, isCaseSensitive: true },
    ),
  );

  let worktrees: Worktree[] = [];
  // The worktree a document belongs to: a review document by its URI authority,
  // any other by its path. A worktree can sit inside another checkout, so the
  // deepest root wins.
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
  // The worktree of a comment thread: the one holding it, else the one its document
  // belongs to (a thread just opened from a gutter "+").
  const threadOwner = (thread: vscode.CommentThread) =>
    worktrees.find((w) => w.commentController.owns(thread)) ?? ownerOf(thread.uri);
  const commentOwner = (comment: vscode.Comment) =>
    worktrees.find((w) => w.commentController.findThreadForComment(comment));

  const controller = createReviewController(
    (document) => ownerOf(document.uri)?.commentController.commentingRanges(document) ?? [],
  );
  subs.push(controller);

  // Gate the "Mark hunk reviewed" title-bar/right-click/keybinding action to editors
  // showing a changeset file (incl. the review diff's working pane).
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
        ok = true; // left (reviewed) pane of the review diff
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

  // Each worktree once, in stack order. A missing path keeps its place in the views
  // but opens nothing.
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
  // The local-PR list and the Copilot tool read one worktree: the first one.
  const primary = worktrees[0];
  updateActiveContext();

  // Initialize view providers
  const changedFilesProvider = new ChangesTree(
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

  // Register Copilot Language Model Tool (optional — requires VS Code 1.93+ and Copilot)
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
    // Language Model API unavailable — extension works without it
  }

  // Register views

  // Changed files tree view with checkbox support
  const changedFilesTreeView = vscode.window.createTreeView(
    "localPrReview.changedFiles",
    {
      treeDataProvider: changedFilesProvider,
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
    // Re-render so the toggled file moves into/out of the collapsed Reviewed
    // bucket. fireChange re-builds from cached files (no git re-run) — reviewed
    // state isn't a working-tree change.
    changedFilesProvider.fireChange();
  });

  // Show the "to review" count as a badge on the activity-bar icon. VS Code surfaces
  // a view's badge on its container icon, so this rides on every tree change (refresh,
  // checkbox toggle, hunk mark) since they all fire onDidChangeTreeData.
  const updateBadge = () => {
    const n = changedFilesProvider.toReviewCount();
    changedFilesTreeView.badge =
      n > 0
        ? { value: n, tooltip: `${n} file${n === 1 ? "" : "s"} to review` }
        : undefined;
    // Show a non-default base in the view header so it's never a mystery why the
    // file list looks the way it does (auto-detect shows nothing).
    // The header also names the stack, or the worktree when it is not the window's
    // folder. A stack's bases are per worktree, in each worktree's tooltip.
    const override = plan.stacked
      ? undefined
      : primary?.localPrManager.getBaseOverride();
    changedFilesTreeView.description =
      [plan.header, override && `base: ${override}`]
        .filter(Boolean)
        .join(" · ") || undefined;
  };
  changedFilesProvider.onDidChangeTreeData(() => updateBadge());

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
    // Also on cursor/click: a diff editor reports no active text editor until you
    // click into a pane, so the active-editor event alone leaves the mark action
    // disabled right after a diff opens. Re-evaluating on selection fixes that.
    vscode.window.onDidChangeTextEditorSelection(() => updateMarkContext()),
    // Re-scan when you reopen the view (see each worktree's window-focus re-scan).
    changedFilesTreeView.onDidChangeVisibility((e) => {
      if (e.visible) {
        worktrees.forEach((w) => w.scheduleRefresh());
      }
    }),
  );
  updateMarkContext();

  // --- Register commands ---

  // Create review for the current branch
  subs.push(
    vscode.commands.registerCommand("localPrReview.createReview", async () => {
      await Promise.all(worktrees.map((w) => w.refreshActiveReview()));
    }),
  );

  // Activate review (click on Local PR)
  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.activateReview",
      async (item: LocalPrItem) => {
        await primary?.activateReview(item.review);
      },
    ),
  );

  // Delete review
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

  // A manual reload does what an external write to the comments store does, for
  // the changes no event reports, such as code that a tool outside VS Code edited.
  subs.push(
    vscode.commands.registerCommand("localPrReview.refresh", async () => {
      await Promise.all(worktrees.map((w) => w.reloadFromStorageNow()));
    }),
  );

  // Expand all in changed files tree
  subs.push(
    vscode.commands.registerCommand("localPrReview.expandAll", async () => {
      const items = changedFilesProvider.getAllExpandableItems();
      for (const item of items) {
        try {
          await changedFilesTreeView.reveal(item, {
            expand: true,
            select: false,
            focus: false,
          });
        } catch {
          // item may not be visible
        }
      }
    }),
  );

  // The worktrees a section's button acts on: the section's own, or every
  // worktree when run from the command palette.
  const worktreesOf = (section: unknown): Worktree[] => {
    if (section instanceof SectionItem) {
      const files = changedFilesProvider.ownerOf(section);
      return worktrees.filter((w) => w.changedFilesProvider === files);
    }
    return worktrees;
  };

  subs.push(
    // "Mark reviewed" in the quick-diff gutter change peek (scm/change/title). VS
    // Code passes the document uri, the change list, and the focused index; we
    // fold the hunk at that change's line into the file's reviewed snapshot. We
    // locate it against OUR snapshot by line (not the passed change ranges) so it
    // stays correct even if the peek belongs to git's vs-HEAD quick diff.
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
    // "Mark hunk reviewed" acting on the hunk at the cursor in the active editor —
    // the reliable per-hunk control for the side-by-side review diff (title-bar
    // button + right-click + keybinding). VS Code won't let us hang an action on a
    // custom diff's hunks, so we mark the hunk at the cursor line of the working
    // (right) pane instead.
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
          // Left (reviewed) pane of the review diff — needed to reach a pure
          // deletion, whose removed lines exist only here.
          filePath = uri.path.startsWith("/") ? uri.path.slice(1) : uri.path;
          side = "old";
        } else {
          return;
        }
        // Empty selection → the hunk at the cursor; a multi-line selection → every
        // hunk it touches (select-all = the whole file).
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
        // Mark-and-advance: jump the cursor to the next change so you can sweep
        // straight down the file. Only for a single-hunk mark (a range was a
        // deliberate multi-hunk pick). Best-effort — no-op if there's no next.
        if (sel.isEmpty) {
          await vscode.commands.executeCommand(
            "workbench.action.compareEditor.nextChange",
          );
        }
      },
    ),
    // Same shortcut from the Changed Files panel: mark the selected file(s) fully
    // reviewed (= checking their box). Keyed on the tree focus, so it doesn't clash
    // with the editor's per-hunk variant above.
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
    // Clear every reviewed mark in one go (button on the Reviewed section). Modal
    // confirm since re-reviewing files one by one would be tedious to redo.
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
    // Mark every not-yet-reviewed file reviewed in one go (button on the To Review
    // section). Modal confirm to match its sibling — it sweeps the whole to-review
    // list (reversible via "Unmark all reviewed").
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
    // Fully reset one file's review (the $(discard) button on Reviewed-section rows).
    // Drops membership AND the watermark, so a file that went partial after an edit
    // leaves Reviewed and re-reviews from scratch (full base ↔ working diff).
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

  // Pick the base this branch is diffed against. Defaults to auto-detect (merge-base
  // vs the train); pointing it at a parent branch fixes the stacked-branch case where
  // the train base would surface the parent's files as "to review".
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
        } // cancelled
        next = entered.trim() || undefined;
      } else {
        next = picked.label;
      }

      localPrManager.setBaseOverride(next);
      await primary.refreshNow();
    }),
  );

  // Open file (working copy)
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

  // Open diff
  subs.push(
    vscode.commands.registerCommand(
      "localPrReview.openDiff",
      async (item: FileChangeItem) => {
        await ownerOfRoot(item.root)?.openDiffForItem(item);
      },
    ),
    // Clicking a file in the "Local Review" Source Control list (resource state).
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

  // Jump to a comment from the Comments navigator: open the file's diff for the
  // current mode and scroll to the comment, rather than the bare working file.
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
          // Reveal the stored line on the right pane first (the fallback), then —
          // since placement is content-addressed across both panes now — if the
          // anchor code sits on a before/left pane, scroll there instead.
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
        // Not in the current change set (e.g. committed while in the
        // uncommitted view) — fall back to the working file at the line.
        const fileUri = vscode.Uri.joinPath(owner.root, arg.filePath);
        const pos = new vscode.Position(arg.startLine, 0);
        await vscode.window.showTextDocument(fileUri, {
          selection: new vscode.Range(pos, pos),
        });
      },
    ),
  );

  // Comment commands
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
          changedFilesProvider.fireChange();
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
          changedFilesProvider.fireChange();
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

  // Stage actions, shared by a thread's header buttons (which pass the comment
  // thread) and the Comments navigator's row buttons (which pass the row), so both
  // carry the same icon and hover text.
  const refreshNavViews = () => {
    localCommentsProvider.refresh();
    worktrees.forEach((w) => w.fileDecorationProvider.refresh());
    changedFilesProvider.fireChange();
  };
  // The worktree and stored thread id behind a thread header or a navigator row.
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

  // Reply from a navigator row, which has no reply box of its own. It reaches a
  // thread with no inline widget (its code was committed/rebased away).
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

  // Walk the To do threads one at a time, across the worktrees in stack order.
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
        changedFilesProvider.fireChange();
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
        // For comments/comment/title, VS Code may pass comment with parent reference
        // We need to find the thread from our controller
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
              changedFilesProvider.fireChange();
            }
          });
      },
    ),
  );

  // Refresh command for Local PRs
  subs.push(
    vscode.commands.registerCommand("localPrReview.refreshPrs", () => {
      localPrsProvider?.refresh();
    }),
  );

  // Open all changed files in a multi-diff editor
  subs.push(
    vscode.commands.registerCommand("localPrReview.openAllDiffs", async () => {
      const allFiles = changedFilesProvider.getAllFileItems();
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

  // Suggest a Change — compose a diff suggestion as an inline comment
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

          // Get the full lines covered by the selection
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
            // User cancelled — dispose empty thread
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
          changedFilesProvider.fireChange();
        } catch (err: any) {
          vscode.window.showErrorMessage(
            `Failed to add suggestion: ${err.message}`,
          );
        }
      },
    ),
  );

  // Disposables
  subs.push(
    changedFilesProvider,
    localCommentsProvider,
    gitFileContentProvider,
    ...(localPrsProvider ? [localPrsProvider] : []),
  );
}

export function deactivate() {}
