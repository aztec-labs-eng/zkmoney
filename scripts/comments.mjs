// The real comments of a source file, by the line each starts on; text quoted in a string, a
// template or JSX is none. Tests: `node --test scripts/comments.test.mjs`.
import ts from "typescript"

const KIND = { ".ts": ts.ScriptKind.TS, ".tsx": ts.ScriptKind.TSX, ".js": ts.ScriptKind.JS }

const isElement = (node) => ts.isJsxElement(node) || ts.isJsxFragment(node)
// Whether JSX text may follow this token: the end of a tag or of a child expression.
function opensJsxText({ kind, parent }) {
  if (kind === ts.SyntaxKind.CloseBraceToken)
    return ts.isJsxExpression(parent) && isElement(parent.parent)
  if (kind !== ts.SyntaxKind.GreaterThanToken) return false
  if (ts.isJsxOpeningElement(parent) || ts.isJsxOpeningFragment(parent)) return true
  if (ts.isJsxSelfClosingElement(parent)) return isElement(parent.parent)
  if (ts.isJsxClosingElement(parent) || ts.isJsxClosingFragment(parent))
    return isElement(parent.parent.parent)
  return false
}

/** Each comment's text, keyed by its 1-based start line. */
export function commentsByLine(text, file) {
  const kind = KIND[/\.[^.]+$/.exec(file)?.[0]] ?? ts.ScriptKind.JS
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
  const found = new Map()
  const add = (pos, end) => {
    const line = source.getLineAndCharacterOfPosition(pos).line + 1
    const texts = found.get(line) ?? found.set(line, []).get(line)
    if (!texts.some((t) => t.pos === pos)) texts.push({ pos, text: text.slice(pos, end) })
  }
  // Comments are trivia before and after tokens; JSX text, and what follows a tag into it, has none.
  const visit = (node) => {
    if (ts.isTokenKind(node.kind)) {
      if (node.kind === ts.SyntaxKind.JsxText) return
      ts.forEachLeadingCommentRange(text, node.pos, add)
      if (!opensJsxText(node)) ts.forEachTrailingCommentRange(text, node.end, add)
      return
    }
    if (node.kind !== ts.SyntaxKind.JSDoc) node.getChildren(source).forEach(visit)
  }
  visit(source)
  return new Map([...found].map(([line, texts]) => [line, texts.map((t) => t.text)]))
}
