#!/usr/bin/env node
/**
 * Checks a PR's title, body, size, stack, docs and the root CLAUDE.md against the team's PR rules,
 * and writes one line per rule to the job summary. It fails the job only when ENFORCE is "true".
 */

import { execFileSync } from "node:child_process"
import { appendFileSync } from "node:fs"
import { posix } from "node:path"
import { pathToFileURL } from "node:url"
import { linear } from "./ci-linear.mjs"

const MAX_BODY_WORDS = 400
const MAX_TITLE_CHARS = 70
const MAX_CHANGED_LINES = 800
const MAX_CLAUDE_MD_WORDS = 1200
const LARGE_PR_LABEL = "large-pr"

const TITLE = /^[a-z]+(\([^()]+\))?!?: \S/
const TITLE_ISSUE = /\((ZKM-\d+)\)$/
const SECTIONS = ["Motivation", "Approach", "Changes"]
/** A `Closes` or `Part of` target as Linear reads it: a bare issue ID or a Linear issue URL. */
const ISSUE_TARGET = /^(?:https:\/\/linear\.app\/[^/\s]+\/issue\/)?(ZKM-\d+)(?:\/\S*)?$/i
/** Branches that live beside main. A PR into one is not a PR into main, nor a stack. */
const LONG_LIVED = [/^next$/, /^v6$/, /^claude\/mobile-app-revival-/]
export const isLongLived = (branch) => LONG_LIVED.some((pattern) => pattern.test(branch))

/** A rule's verdict: ok is true (pass), false (fail) or null (skipped). */
const verdict = (rule, ok, reason) => ({ rule, ok, reason })

/** Body text without fenced code, comments, inline code, images, tags, URLs and issue links. */
function prose(markdown) {
  return (markdown ?? "")
    .replace(/^(?:closes|part of) \S*ZKM-\d+\S*[ \t]*$/gim, " ")
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/<picture>[\s\S]*?<\/picture>/gi, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/<[^>]+>/g, " ")
    .replace(/\bhttps?:\/\/\S+/g, " ")
}

/** Words of prose: whitespace-separated tokens holding a letter or digit. */
export const proseWords = (markdown) =>
  prose(markdown)
    .split(/\s+/)
    .filter((token) => /[\p{L}\p{N}]/u.test(token)).length

/** Whether text shows an image other than a badge. */
function hasImage(markdown) {
  const text = (markdown ?? "").replace(/<!--[\s\S]*?-->/g, "")
  const sources = [
    ...[...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)/g)].map((m) => m[1]),
    ...[...text.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/gi)]
      .filter((m) => !/\balt="Open in /i.test(m[0]))
      .map((m) => m[1]),
  ]
  return sources.some((src) => !/img\.shields\.io|\/badges?\//.test(src))
}

/** The issue a conventional title ends with, or the reasons the title breaks the rule. */
export function titleRule(title) {
  const problems = []
  if (!TITLE.test(title)) problems.push("is not `type(scope): subject`")
  const issue = title.trim().match(TITLE_ISSUE)?.[1]
  if (!issue) problems.push("does not end with `(ZKM-n)`")
  const length = title.trim().length
  if (length > MAX_TITLE_CHARS) problems.push(`has ${length} characters (max ${MAX_TITLE_CHARS})`)
  return { issue, problems }
}

/** Markdown outside fenced code and HTML comments: what a reader sees as text. */
const shown = (markdown) => outsideFences(markdown ?? "").replace(/<!--[\s\S]*?-->/g, "")

/** The issues a body's `Closes` and `Part of` lines name, and the lines that name no bare issue. */
export function closingLines(body) {
  const found = { closes: [], partOf: [], malformed: [] }
  for (const [line, word, target] of shown(body).matchAll(
    /^(closes|part of)[ \t]+(.*?)[ \t]*$/gim,
  )) {
    const issue = target.match(ISSUE_TARGET)?.[1]?.toUpperCase()
    if (!issue) found.malformed.push(line.trim())
    else found[/^closes$/i.test(word) ? "closes" : "partOf"].push(issue)
  }
  return found
}

/** Reasons the body breaks the rule. issue is the one the title names, when it names one. */
export function bodyRule(body, issue) {
  const text = body ?? ""
  const problems = []
  const missing = SECTIONS.filter((h) => !new RegExp(`^##[ \\t]+${h}[ \\t]*$`, "im").test(text))
  if (missing.length) problems.push(`lacks ${missing.map((h) => `## ${h}`).join(", ")}`)
  const extra = [...shown(text).matchAll(/^##[ \t]+(.*?)[ \t]*$/gm)]
    .map((m) => m[1])
    .filter((h) => !SECTIONS.includes(h) && !/^(Required before merging|Test plan)\b/i.test(h))
  if (extra.length) problems.push(`has other sections: ${extra.map((h) => `## ${h}`).join(", ")}`)
  if (/^[ \t]*[-*+][ \t]+\[[ xX]\]/m.test(shown(text))) problems.push("has a checklist")
  if (/^#+[ \t]*Test plan\b/im.test(shown(text))) problems.push("has a test plan")
  const { closes, partOf, malformed } = closingLines(text)
  for (const line of malformed) problems.push(`has \`${line}\`: name a bare issue ID or URL`)
  if (!closes.length) problems.push("has no `Closes <sub-issue>` line")
  else if (issue && !closes.includes(issue))
    problems.push(`closes ${closes.join(", ")}, not the title's ${issue}`)
  if (!partOf.length) problems.push("has no `Part of <umbrella>` line")
  if (!hasImage(text)) problems.push("has no image")
  const words = proseWords(text)
  if (words > MAX_BODY_WORDS) problems.push(`has ${words} words of prose (max ${MAX_BODY_WORDS})`)
  if (/^#+[ \t]*Required before merging/im.test(text))
    problems.push("has a Required before merging section")
  if (/\bGenerated with \[|alt="Open in |!\[Open in /i.test(text))
    problems.push("has a tool footer")
  return problems
}

/** Whether a changed file is a lockfile or generated output, which the size rule does not count. */
const isGenerated = (path) =>
  /(^|\/)(pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?|[^/]+\.lock)$/.test(path) ||
  /^packages\/contracts\/(src\/artifacts|pinned)\//.test(path) ||
  /(^|\/)__snapshots__\/|\.snap$/.test(path) ||
  /(^|\/)dist\//.test(path) ||
  path.startsWith("vendor/")

/** Changed lines, not counting generated files or files the PR deletes. */
const changedLines = (files) =>
  files
    .filter((f) => f.status !== "removed" && !isGenerated(f.filename))
    .reduce((sum, f) => sum + f.additions + f.deletions, 0)

const ALLOWED_MD =
  /^((internal-docs|packages\/docs\/content|\.claude\/(skills|agents|review)|\.labsbox|\.design-sync)\/|SECURITY\.md$)/

/** The Markdown files a PR adds outside the places docs belong. */
const misplacedDocs = (files) =>
  files
    .filter((f) => ["added", "renamed", "copied"].includes(f.status) && f.filename.endsWith(".md"))
    .map((f) => f.filename)
    .filter((p) => !ALLOWED_MD.test(p) && posix.basename(p) !== "README.md")

const outsideFences = (markdown) => markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")

/** Relative link targets in Markdown, without anchors or queries. */
function relativeLinks(markdown) {
  const text = outsideFences(markdown)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/`[^`\n]*`/g, "")
  const targets = [
    ...[...text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map((m) => m[1]),
  ]
  // A root-absolute target can be a site route, as in the product docs in packages/docs/content.
  return targets
    .filter((t) => !/^([a-z][a-z0-9+.-]*:|#|\/)/i.test(t))
    .map((t) => t.replace(/[#?].*$/, ""))
    .filter(Boolean)
}

/** Whether a link target, relative to the file at `from`, names something in tree. */
function resolves(tree, from, target) {
  let decoded = target
  try {
    decoded = decodeURIComponent(target)
  } catch {}
  const path = posix.normalize(posix.join(posix.dirname(from), decoded)).replace(/\/$/, "")
  return path === "." || (!path.startsWith("..") && tree.has(path))
}

/** `file: target` for each relative link in a Markdown file that names nothing in tree. */
const brokenLinks = (file, markdown, tree) =>
  [...new Set(relativeLinks(markdown))]
    .filter((t) => !resolves(tree, file, t))
    .map((t) => `${file}: ${t}`)

/** Whitespace-separated words, as `wc -w` counts them. */
const words = (text) => text.split(/\s+/).filter(Boolean).length

/** The verdicts for a PR, given everything read about it. */
export function evaluate(facts) {
  const {
    pr,
    files,
    tree,
    markdown,
    claudeMd,
    parent,
    diagram,
    parentDiagram,
    duplicates,
    siblings,
    reachesMain,
  } = facts
  if (isLongLived(pr.base.ref))
    return [verdict("scope", null, `skipped: long-lived base \`${pr.base.ref}\``)]
  if (!reachesMain)
    return [verdict("scope", null, `skipped: the base \`${pr.base.ref}\` does not lead to main`)]
  const rows = []

  const { issue, problems: titleProblems } = titleRule(pr.title)
  rows.push(verdict("title", !titleProblems.length, titleProblems.join("; ") || pr.title))
  if (!issue)
    rows.push(
      verdict("linear parent", null, "no issue in the title"),
      verdict("linear diagram", null, "no issue in the title"),
      verdict("unique issue", null, "no issue in the title"),
    )
  else {
    if (parent === undefined)
      rows.push(verdict("linear parent", null, "Linear secrets absent or Linear unreachable"))
    else if (parent === null)
      rows.push(verdict("linear parent", false, `${issue} has no parent issue in Linear`))
    else rows.push(verdict("linear parent", true, `${issue} is under ${parent}`))
    if (diagram === undefined)
      rows.push(verdict("linear diagram", null, "Linear secrets absent or Linear unreachable"))
    else {
      const bare = [!diagram && issue, parent && parentDiagram === false && parent].filter(Boolean)
      rows.push(
        verdict(
          "linear diagram",
          !bare.length,
          bare.length
            ? `${bare.join(" and ")} show${bare.length > 1 ? "" : "s"} no diagram in the body`
            : `${[issue, parent].filter(Boolean).join(" and ")} show a diagram`,
        ),
      )
    }
    if (duplicates === undefined) rows.push(verdict("unique issue", null, "search failed"))
    else
      rows.push(
        verdict(
          "unique issue",
          !duplicates.length,
          duplicates.length
            ? `${issue} is also in ${duplicates.map((n) => `#${n}`).join(", ")}`
            : `no other PR names ${issue}`,
        ),
      )
  }

  const bodyProblems = bodyRule(pr.body, issue)
  const { partOf } = closingLines(pr.body)
  if (parent && partOf.length && !partOf.includes(parent))
    bodyProblems.push(`is part of ${partOf.join(", ")}, not the Linear parent ${parent}`)
  rows.push(
    verdict(
      "body",
      !bodyProblems.length,
      bodyProblems.join("; ") || `${proseWords(pr.body)} words`,
    ),
  )

  // GitHub refuses the file list of a very large diff, so the size then counts every line.
  const lines = files ? changedLines(files) : pr.additions + pr.deletions
  const large = pr.labels.some((l) => l.name === LARGE_PR_LABEL)
  rows.push(
    verdict(
      "size",
      lines <= MAX_CHANGED_LINES || large,
      `${lines} changed lines ${files ? "without generated files" : "in all files"}` +
        (lines > MAX_CHANGED_LINES
          ? large
            ? `, \`${LARGE_PR_LABEL}\` label`
            : ` (max ${MAX_CHANGED_LINES})`
          : ""),
    ),
  )

  // `gh stack link` needs two PRs, so a lone PR into main may stand outside a stack.
  const lone = pr.base.ref === "main" && !siblings?.length
  rows.push(
    verdict(
      "stack",
      Boolean(pr.stack) || lone,
      pr.stack
        ? `in stack ${pr.stack.number}`
        : lone
          ? "a lone PR into main"
          : "the PR is not in a `gh stack`",
    ),
  )
  if (siblings === undefined)
    rows.push(verdict("siblings", null, "no Linear parent to compare, or Linear unreachable"))
  else {
    const apart = siblings.filter((s) => !pr.stack || s.stackId !== pr.stack.id)
    rows.push(
      verdict(
        "siblings",
        !apart.length,
        apart.length
          ? `${apart.map((s) => `#${s.number}`).join(", ")} share ${parent} but not this PR's stack`
          : `${siblings.length} open PR(s) under ${parent}, all in this stack`,
      ),
    )
  }

  const humans = pr.assignees.filter((a) => a.type !== "Bot" && !a.login.endsWith("[bot]"))
  rows.push(
    verdict(
      "assignee",
      pr.assignees.length > 0 && humans.length === pr.assignees.length,
      pr.assignees.length ? pr.assignees.map((a) => a.login).join(", ") : "no assignee",
    ),
  )

  if (!files) rows.push(verdict("docs", null, "GitHub did not list the changed files"))
  else {
    const misplaced = misplacedDocs(files)
    const broken = Object.entries(markdown).flatMap(([file, text]) => brokenLinks(file, text, tree))
    const docProblems = [
      ...misplaced.map(
        (p) => `${p} is outside internal-docs/ and packages/docs/content/, and is not a README`,
      ),
      ...broken.map((b) => `${b} does not resolve`),
    ]
    rows.push(
      verdict(
        "docs",
        !docProblems.length,
        docProblems.join("; ") || `${Object.keys(markdown).length} changed Markdown files`,
      ),
    )
  }

  const claudeWords = words(claudeMd)
  rows.push(
    verdict(
      "CLAUDE.md size",
      claudeWords <= MAX_CLAUDE_MD_WORDS,
      `${claudeWords} words (max ${MAX_CLAUDE_MD_WORDS})`,
    ),
  )
  return rows
}

const gh = (...args) =>
  execFileSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 256 << 20 })
const ghJson = (...args) => JSON.parse(gh(...args))
const ghLines = (...args) =>
  gh("--paginate", ...args)
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))

/** The text of a file at a commit, or undefined when it is absent. */
function fileAt(repo, sha, path) {
  try {
    return gh(
      "-H",
      "Accept: application/vnd.github.raw",
      `repos/${repo}/contents/${encodeURI(path)}?ref=${sha}`,
    )
  } catch {
    return undefined
  }
}

/**
 * An issue's Linear parent, that parent's children, and whether the issue's body and the parent's
 * body show a diagram. The parent is null when the issue has none or does not exist, and undefined
 * when Linear cannot be read.
 */
async function linearParent(env, issue) {
  if (!env.LINEAR_CLIENT_ID || !env.LINEAR_CLIENT_SECRET) return {}
  try {
    const data = await linear(env)(
      `query($id: String!) {
        issue(id: $id) {
          description
          parent { identifier description children(first: 250) { nodes { identifier } } }
        }
      }`,
      { id: issue },
    )
    const parent = data.issue?.parent
    return {
      parent: parent?.identifier ?? null,
      children: parent?.children.nodes.map((n) => n.identifier) ?? [],
      diagram: hasImage(data.issue?.description),
      parentDiagram: parent ? hasImage(parent.description) : undefined,
    }
  } catch (error) {
    if (/not found/i.test(error.message)) return { parent: null, children: [], diagram: false }
    console.error(`pr-policy: Linear read failed: ${error}`)
    return {}
  }
}

/** Other open PRs whose title ends with one of issues, each with its stack id. */
function openPrsFor(repo, number, issues) {
  const wanted = new Set(issues)
  return gh(
    "--paginate",
    "--jq",
    ".items[] | {number, title}",
    `search/issues?per_page=100&q=${encodeURIComponent(`repo:${repo} is:pr is:open in:title ZKM`)}`,
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((i) => i.number !== number && wanted.has(i.title.trim().match(TITLE_ISSUE)?.[1]))
    .map((i) => ({
      number: i.number,
      stackId: ghJson(`repos/${repo}/pulls/${i.number}`).stack?.id,
    }))
}

/** Other open or merged PRs whose title names issue. */
function duplicatePrs(repo, number, issue) {
  try {
    const items = ghJson(
      "-X",
      "GET",
      "search/issues",
      "-f",
      `q=repo:${repo} is:pr in:title "${issue}"`,
      "-f",
      "per_page=100",
    ).items
    return items
      .filter(
        (i) =>
          i.number !== number &&
          new RegExp(`\\b${issue}\\b(?!\\d)`).test(i.title) &&
          (i.state === "open" || i.pull_request?.merged_at),
      )
      .map((i) => i.number)
  } catch (error) {
    console.error(`pr-policy: duplicate search failed: ${error.stderr ?? error}`)
    return undefined
  }
}

/**
 * Whether a base leads to main: it is main, or the head of an open PR whose base leads to main.
 * A long-lived branch leads nowhere, whatever PR tracks it. basesOf(branch) gives the bases of the
 * open PRs with that head.
 */
export function reachesMain(base, basesOf, seen = new Set()) {
  if (base === "main") return true
  if (isLongLived(base) || seen.has(base)) return false
  seen.add(base)
  return basesOf(base).some((next) => reachesMain(next, basesOf, seen))
}

/** Reads what the rules need about a PR from GitHub and Linear. */
export async function gather(repo, number, env) {
  const pr = ghJson(`repos/${repo}/pulls/${number}`)
  const owner = repo.split("/")[0]
  const basesOf = (branch) =>
    ghJson(`repos/${repo}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`).map(
      (p) => p.base.ref,
    )
  // A gh stack keeps its base when the PR below it merges and its branch stays.
  if (
    isLongLived(pr.base.ref) ||
    (pr.stack?.base?.ref !== "main" && !reachesMain(pr.base.ref, basesOf))
  )
    return { pr, reachesMain: false }
  const sha = pr.head.sha
  let files = null
  try {
    files = ghLines(
      "--jq",
      ".[] | {filename, status, additions, deletions}",
      `repos/${repo}/pulls/${number}/files?per_page=100`,
    )
  } catch (error) {
    console.error(`pr-policy: no file list: ${error.stderr ?? error}`)
  }
  const tree = new Set(
    ghJson(`repos/${repo}/git/trees/${sha}?recursive=1`).tree.map((entry) => entry.path),
  )
  const markdown = Object.fromEntries(
    (files ?? [])
      .filter((f) => f.status !== "removed" && f.filename.endsWith(".md"))
      .map((f) => [f.filename, fileAt(repo, sha, f.filename) ?? ""]),
  )
  const issue = titleRule(pr.title).issue
  const { parent, children, diagram, parentDiagram } = issue ? await linearParent(env, issue) : {}
  let siblings
  if (parent)
    try {
      siblings = openPrsFor(repo, pr.number, children)
    } catch (error) {
      console.error(`pr-policy: sibling search failed: ${error.stderr ?? error}`)
    }
  return {
    pr,
    reachesMain: true,
    files,
    tree,
    markdown,
    claudeMd: fileAt(repo, sha, "CLAUDE.md") ?? "",
    parent,
    diagram,
    parentDiagram,
    siblings,
    duplicates: issue ? duplicatePrs(repo, pr.number, issue) : undefined,
  }
}

const MARK = { true: "pass", false: "FAIL", null: "skip" }

/** The job summary: one table row per rule. */
const summary = (number, rows, enforce) =>
  [
    `### pr-policy for #${number}${enforce ? "" : " (report-only)"}`,
    "",
    "| Rule | Verdict | Reason |",
    "| --- | --- | --- |",
    ...rows.map((r) => `| ${r.rule} | ${MARK[r.ok]} | ${r.reason.replaceAll("|", "\\|")} |`),
    "",
  ].join("\n")

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env
  const enforce = env.ENFORCE === "true"
  const number = Number(env.PR_NUMBER)
  const rows = evaluate(await gather(env.GITHUB_REPOSITORY, number, env))
  const text = summary(number, rows, enforce)
  console.log(text)
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text)
  if (enforce && rows.some((r) => r.ok === false)) process.exit(1)
}
