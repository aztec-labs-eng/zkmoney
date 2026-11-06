#!/usr/bin/env node
// Fails when the working tree adds a test-lint violation since its merge base with --base. It
// compares the violations in each changed test file with the same file at the base, following
// renames, so the ones that predate a rule need no record. A violation is keyed by its file, the
// titles of the tests around it and its call up to the first argument, such as `it.skip("a"` in
// `describe("b"`. It passes only when the base held one with the same key, as when code is
// reindented, reflowed or moved within the file.
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { parseArgs } from "node:util"

import { Linter } from "eslint"

import config from "./eslint.config.mjs"
import { isTestFile, repoRoot } from "./files.mjs"

const git = (...args) =>
  execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "pipe"],
  })

/** `{ oldPath, newPath }` per changed file from `git diff --name-status -z -M` output. */
export function changedFiles(output) {
  const fields = output.split("\0")
  const files = []
  for (let i = 0; i < fields.length - 1; ) {
    const [status] = fields[i++]
    const paths = fields.slice(i, (i += status === "R" ? 2 : 1))
    if (status === "R") files.push({ oldPath: paths[0], newPath: paths[1] })
    else if (status === "A") files.push({ newPath: paths[0] })
    else if (status === "D") files.push({ oldPath: paths[0] })
    else files.push({ oldPath: paths[0], newPath: paths[0] })
  }
  return files
}

/** Violations in `added` that no violation in `removed` accounts for. */
export function introduced(added, removed) {
  const available = new Map()
  for (const { key } of removed) available.set(key, (available.get(key) ?? 0) + 1)
  return added.filter(({ key }) => {
    const left = available.get(key) ?? 0
    if (left > 0) available.set(key, left - 1)
    return left === 0
  })
}

const linter = new Linter({ cwd: repoRoot })
const isTitle = (node) => node?.type === "Literal" || node?.type === "TemplateLiteral"

/** Each violation in `source`, keyed so that formatting and moves keep the key. */
export function violations(source, path) {
  const messages = linter.verify(source, config, resolve(repoRoot, path))
  const code = linter.getSourceCode()
  const text = (from, to) =>
    code.ast.tokens
      .filter((token) => token.range[0] >= from && token.range[1] <= to)
      .map((token) => token.value)
      .join(" ")
  const callText = (node) => text(node.range[0], (node.arguments[0] ?? node).range[1])
  // Without the call, so that removing `.skip` from a suite keeps its contents' keys.
  const title = (node) => text(...node.arguments[0].range)
  return messages
    .filter((message) => message.ruleId || message.fatal)
    .map(({ ruleId, line, column, endLine, endColumn, message, fatal }) => {
      if (fatal) return { path, ruleId: "parse", line, message, key: `parse\0${path}` }
      const start = code.getIndexFromLoc({ line, column: column - 1 })
      // The reported code itself, so that `{ skip: true }` and `{ only: true }` differ.
      const reported = text(start, code.getIndexFromLoc({ line: endLine, column: endColumn - 1 }))
      let node = code.getNodeByRangeIndex(start)
      while (node && node.type !== "CallExpression") node = node.parent
      const titles = []
      for (let parent = node?.parent; parent; parent = parent.parent)
        if (parent.type === "CallExpression" && isTitle(parent.arguments[0]))
          titles.unshift(title(parent))
      return {
        path,
        ruleId,
        line,
        message,
        key: [path, ruleId, ...titles, node && callText(node), reported].join("\0"),
      }
    })
}

function main() {
  const { values, positionals } = parseArgs({
    options: { base: { type: "string", default: "origin/main" } },
    allowPositionals: true,
  })
  const named = positionals.map((path) => relative(repoRoot, resolve(path)))
  if (named.length > 0 && !named.some(isTestFile)) return
  const base = git("merge-base", values.base, "HEAD").trim()
  const checked = (path) => isTestFile(path) && (named.length === 0 || named.includes(path))

  const files = changedFiles(git("diff", "--name-status", "-z", "-M", "--no-ext-diff", base))
  for (const path of git("ls-files", "-z", "--others", "--exclude-standard").split("\0"))
    if (checked(path)) files.push({ newPath: path })

  const pairs = files.filter(({ newPath }) => newPath && checked(newPath))
  const added = pairs.flatMap(({ newPath }) =>
    violations(readFileSync(resolve(repoRoot, newPath), "utf8"), newPath),
  )
  // A renamed file keeps its base violations.
  const removed =
    added.length === 0
      ? []
      : pairs
          .filter(({ oldPath }) => oldPath && isTestFile(oldPath))
          .flatMap(({ oldPath, newPath }) => violations(git("show", `${base}:${oldPath}`), newPath))
  const failures = introduced(added, removed)

  if (failures.length === 0) {
    console.log(`test-lint: no new violations since ${base.slice(0, 12)}`)
    return
  }
  for (const { path, line, ruleId, message } of failures)
    console.error(`${path}:${line}  ${ruleId}  ${message}`)
  console.error("\nRemove the new test-lint violations (packages/tooling/test-lint/README.md).")
  process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) main()
