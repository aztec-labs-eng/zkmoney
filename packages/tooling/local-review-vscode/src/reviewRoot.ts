import * as path from "path"
import * as vscode from "vscode"

/** The checkout under review: the window's folder, or the worktree that Set Review Worktree picked. */
let root: vscode.Uri | undefined

export function setReviewRoot(uri: vscode.Uri): void {
  root = uri
}

export function reviewRoot(): vscode.Uri | undefined {
  return root
}

/** The path of `uri` under the review root, with `/` separators. A path outside the root stays absolute, as `asRelativePath` leaves it. */
export function relativeToRoot(uri: vscode.Uri): string {
  if (!root) {
    return uri.fsPath
  }
  const rel = path.relative(root.fsPath, uri.fsPath)
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return uri.fsPath
  }
  return rel.split(path.sep).join("/")
}
