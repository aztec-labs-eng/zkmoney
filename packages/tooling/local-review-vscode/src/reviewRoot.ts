import * as path from "path"
import * as vscode from "vscode"

export function relativeToRoot(root: vscode.Uri, uri: vscode.Uri): string {
  const rel = path.relative(root.fsPath, uri.fsPath)
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return uri.fsPath
  }
  return rel.split(path.sep).join("/")
}

export function isUnderRoot(root: vscode.Uri, uri: vscode.Uri): boolean {
  return relativeToRoot(root, uri) !== uri.fsPath
}
