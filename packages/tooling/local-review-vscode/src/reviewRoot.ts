import * as path from "path"
import * as vscode from "vscode"

// A review root is the checkout a review reads: the window's folder, the
// worktree that Set Review Worktree picked, or one worktree of a stack.

/** The path of `uri` under `root`, with `/` separators. A path outside the root stays absolute, as `asRelativePath` leaves it. */
export function relativeToRoot(root: vscode.Uri, uri: vscode.Uri): string {
  const rel = path.relative(root.fsPath, uri.fsPath)
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return uri.fsPath
  }
  return rel.split(path.sep).join("/")
}

/** Whether `uri` is `root` or a path under it. */
export function isUnderRoot(root: vscode.Uri, uri: vscode.Uri): boolean {
  return relativeToRoot(root, uri) !== uri.fsPath
}
