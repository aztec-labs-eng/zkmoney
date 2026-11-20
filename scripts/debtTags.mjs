// The debt ratchet's count: each `eslint-disable… <rules> -- ZKM-<n>` comment counts once per rule for
// each issue it names. A tag that a change adds over a line whose code the base already had is old
// debt made visible, and does not count; a tag the base already had over that line counts on both
// sides. Tests: `node --test scripts/debtTags.test.mjs`.
import ts from "typescript"
import { commentsByLine } from "./comments.mjs"

const DISABLE = /eslint-disable(-next-line|-line)?([\w-]*)(.*?)\s--+\s(.*)/s
const isCodeLine = (text) => text.trim() !== "" && !/^\s*(\/\/|\/\*|\*|\{\/\*)/.test(text)

/** The 1-based line a disable at `line` silences: its own, or the next code line after the comment. */
function silenced(lines, line, comment, nextLine) {
  if (!nextLine) return line
  let at = line + comment.split("\n").length
  while (at <= lines.length && !isCodeLine(lines[at - 1])) at++
  return at
}

/** Each tag in `sources` (path → text): where it sits, the line it silences, its rules per issue. */
function sites(sources) {
  const found = []
  for (const [file, text] of sources) {
    if (!text.includes("eslint-disable")) continue
    const lines = text.split("\n")
    for (const [line, comments] of commentsByLine(text, file))
      for (const comment of comments) {
        const m = DISABLE.exec(comment)
        if (!m) continue
        const target = silenced(lines, line, comment, m[1] === "-next-line")
        const rules = Math.max(1, m[3].split(",").filter((rule) => rule.trim()).length)
        for (const [issue] of m[4].matchAll(/ZKM-\d+/g)) found.push({ file, line, target, issue, rules })
      }
  }
  return found
}

// A line's code as tokens, string and template text kept, comments and layout dropped. A trailing
// comma is layout.
function tokens(text) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true, ts.LanguageVariant.Standard, text)
  const out = []
  // Each open template's `${`, so its `}` rescans as template text.
  const braces = []
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scanner.scan()) {
    if (kind === ts.SyntaxKind.TemplateHead) braces.push("template")
    else if (kind === ts.SyntaxKind.OpenBraceToken) braces.push("brace")
    else if (kind === ts.SyntaxKind.CloseBraceToken && braces.pop() === "template") {
      kind = scanner.reScanTemplateToken(false)
      if (kind === ts.SyntaxKind.TemplateMiddle) braces.push("template")
    }
    const closes = [ts.SyntaxKind.CloseParenToken, ts.SyntaxKind.CloseBracketToken, ts.SyntaxKind.CloseBraceToken]
    if (closes.includes(kind) && out.at(-1) === ",") out.pop()
    out.push(scanner.getTokenText())
  }
  return out.join("\u0000")
}

/**
 * What a `git diff -U0` (rename detection on) changes: `added(path, line)`, the lines it adds;
 * `code(path, line)`, those in a hunk whose code changed, not only its comments or layout; and
 * `base(path, line)`, the base lines a line whose code did not change came from, as
 * `[path, lines]`: its own line, or every old line of the comment- or layout-only hunk it sits in.
 */
export function changesIn(diff) {
  const added = new Map()
  const code = new Map()
  const hunks = new Map()
  const from = new Map()
  const into = (map, file) => map.get(file) ?? map.set(file, new Set()).get(file)
  let [oldFile, file, hunk] = [null, null, null]
  const close = () => {
    if (!hunk) return
    const moved = tokens(hunk.removed.join("\n")) === tokens(hunk.added.join("\n"))
    for (let i = 0; i < hunk.newCount; i++) {
      into(added, file).add(hunk.newStart + i)
      if (!moved) into(code, file).add(hunk.newStart + i)
    }
    ;(hunks.get(file) ?? hunks.set(file, []).get(file)).push(hunk)
    hunk = null
  }
  for (const row of diff.split("\n")) {
    if (row.startsWith("diff --git ")) {
      close()
      ;[oldFile, file] = [null, null]
    } else if (row.startsWith("rename from ")) oldFile = row.slice(12)
    else if (row.startsWith("rename to ")) {
      file = row.slice(10)
      from.set(file, oldFile)
    } else if (row.startsWith("--- ")) {
      close()
      oldFile = row.slice(4).replace(/^a\//, "")
    } else if (row.startsWith("+++ ")) {
      file = row.slice(4).replace(/^b\//, "")
      if (oldFile && oldFile !== "/dev/null") from.set(file, oldFile)
    } else if (row.startsWith("@@") && file) {
      close()
      const [, oldStart, oldCount, newStart, newCount] = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row)
      hunk = {
        oldStart: Number(oldStart),
        oldCount: Number(oldCount ?? 1),
        newStart: Number(newStart),
        newCount: Number(newCount ?? 1),
        removed: [],
        added: [],
      }
    } else if (hunk && row.startsWith("-")) hunk.removed.push(row.slice(1))
    else if (hunk && row.startsWith("+")) hunk.added.push(row.slice(1))
  }
  close()
  const has = (map) => (path, line) => map.get(path)?.has(line) ?? false
  const base = (path, line) => {
    const was = from.get(path) ?? path
    let shift = 0
    for (const h of hunks.get(path) ?? []) {
      if (line >= h.newStart && line < h.newStart + h.newCount)
        return [was, Array.from({ length: h.oldCount }, (_, i) => h.oldStart + i)]
      const end = h.newCount === 0 ? h.newStart : h.newStart + h.newCount - 1
      if (end < line) shift += h.newCount - h.oldCount
    }
    return [was, [line - shift]]
  }
  return { added: has(added), code: has(code), base }
}

/**
 * Tags per issue at the base and at HEAD. A HEAD tag that the change added over a line whose code
 * it did not change counts only as far as the base had tags of that issue over that line, after the
 * tags the change kept there. `total` is HEAD's tags whatever their issue, so a tag moved to another
 * issue still counts in it, and a tag added over an old line counts only in place of a base tag.
 */
export function ratchetCounts(baseSources, headSources, changes) {
  const before = new Map()
  const atBase = new Map()
  const atLine = new Map()
  const add = (map, key, n) => map.set(key, (map.get(key) ?? 0) + n)
  // Claims up to `n` of the base's tags over `lines` of `file`, each once.
  const claim = (map, [file, lines], suffix, n) => {
    let counted = 0
    for (const line of lines) {
      const key = `${file}\u0000${line}${suffix}`
      const found = Math.min(n - counted, map.get(key) ?? 0)
      map.set(key, (map.get(key) ?? 0) - found)
      counted += found
    }
    return counted
  }
  for (const s of sites(baseSources)) {
    add(before, s.issue, s.rules)
    add(atBase, `${s.file}\u0000${s.target}\u0000${s.issue}`, s.rules)
    add(atLine, `${s.file}\u0000${s.target}`, s.rules)
  }
  const after = new Map()
  let total = 0
  const heads = sites(headSources)
  const kept = heads.filter((s) => !changes.added(s.file, s.line))
  // A kept tag counts, and claims its line's base tags first, so a tag added beside it finds none.
  for (const s of kept) {
    add(after, s.issue, s.rules)
    total += s.rules
    if (changes.code(s.file, s.target)) continue
    claim(atBase, changes.base(s.file, s.target), `\u0000${s.issue}`, s.rules)
    claim(atLine, changes.base(s.file, s.target), "", s.rules)
  }
  for (const s of heads.filter((s) => !kept.includes(s))) {
    if (changes.code(s.file, s.target)) {
      add(after, s.issue, s.rules)
      total += s.rules
    } else {
      add(after, s.issue, claim(atBase, changes.base(s.file, s.target), `\u0000${s.issue}`, s.rules))
      total += claim(atLine, changes.base(s.file, s.target), "", s.rules)
    }
  }
  return { before, after, total }
}

/** Each issue whose count rose from `before` to `after`, as `[issue, was, now]`. */
export const rises = (before, after) =>
  [...new Set([...before.keys(), ...after.keys()])]
    .sort()
    .map((issue) => [issue, before.get(issue) ?? 0, after.get(issue) ?? 0])
    .filter(([, was, now]) => now > was)
