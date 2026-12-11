/**
 * Checks a `gh pr create` or `gh pr edit` command against pr-policy's title and body rules before it
 * runs, so a PR opened by any tool gets the feedback that CI would give. The PreToolUse hook in
 * .claude/hooks/pr-create-check.mjs calls it.
 */

import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { bodyRule, isLongLived, titleRule } from "./pr-policy.mjs"

const DYNAMIC = Symbol("dynamic")

/** Shell words of a command, split at unquoted `&&`, `||`, `;` and `|`. A word with `$(` or a
 * backtick outside single quotes becomes DYNAMIC, because its value is known only when it runs. */
export function segments(command) {
  const out = [[]]
  let word = null
  let dynamic = false
  const end = () => {
    if (word !== null) out.at(-1).push(dynamic ? DYNAMIC : word)
    word = null
    dynamic = false
  }
  for (let i = 0; i < command.length; i++) {
    const c = command[i]
    if (c === "'") {
      const j = command.indexOf("'", i + 1)
      word = (word ?? "") + command.slice(i + 1, j < 0 ? undefined : j)
      i = j < 0 ? command.length : j
    } else if (c === '"') {
      let j = i + 1
      let text = ""
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === "\\" && j + 1 < command.length) text += command[++j]
        else text += command[j]
      }
      if (/\$\(|`/.test(text)) dynamic = true
      word = (word ?? "") + text
      i = j
    } else if (c === "\\" && i + 1 < command.length) {
      if (command[i + 1] !== "\n") word = (word ?? "") + command[i + 1]
      i++
    } else if (/\s/.test(c)) end()
    else if (c === ";" || c === "|" || c === "&") {
      end()
      if (command[i + 1] === c) i++
      out.push([])
    } else {
      if (c === "$" && command[i + 1] === "(") dynamic = true
      if (c === "`") dynamic = true
      word = (word ?? "") + c
    }
  }
  end()
  return out
}

const FLAGS = {
  "-t": "title",
  "--title": "title",
  "-b": "body",
  "--body": "body",
  "-F": "bodyFile",
  "--body-file": "bodyFile",
  "-B": "base",
  "--base": "base",
}

/** The options of one `gh pr create|edit` word list. */
function options(words) {
  const opts = { flags: new Set() }
  for (let i = 3; i < words.length; i++) {
    const w = words[i]
    if (w === DYNAMIC) continue
    const eq = w.startsWith("--") ? w.indexOf("=") : -1
    const flag = eq > 0 ? w.slice(0, eq) : w
    if (FLAGS[flag]) opts[FLAGS[flag]] = eq > 0 ? w.slice(eq + 1) : words[++i]
    else if (w.startsWith("-")) opts.flags.add(flag)
  }
  return opts
}

const git = (cwd, ...args) =>
  execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()

/** Whether a start-review on the current branch reviewed HEAD or a commit below it. start-review
 * records `<commit> <branch>` at the worktree's `local-review-head` git path. */
export function reviewed(cwd) {
  try {
    const [commit, branch] = readFileSync(
      resolve(cwd, git(cwd, "rev-parse", "--git-path", "local-review-head")),
      "utf8",
    )
      .trim()
      .split(" ")
    if (branch !== git(cwd, "branch", "--show-current")) return false
    git(cwd, "merge-base", "--is-ancestor", commit, "HEAD")
    return true
  } catch {
    return false
  }
}

/** The reasons a PR command breaks the rules, or an empty list. */
export function problems(command, cwd) {
  const found = []
  for (const words of segments(command)) {
    const verb = words[0] === "gh" && words[1] === "pr" ? words[2] : undefined
    if (verb !== "create" && verb !== "edit") continue
    const o = options(words)
    if (verb === "create") {
      if (o.base && o.base !== DYNAMIC && o.base !== "main" && !isLongLived(o.base))
        found.push(
          `the base \`${o.base}\` is a feature branch: stack the PR with \`gh stack link\``,
        )
      if (o.base && isLongLived(o.base)) continue
      if (!o.flags.has("--draft") && !o.flags.has("-d")) found.push("the PR is not a `--draft`")
      for (const f of ["--fill", "-f", "--fill-first", "--fill-verbose", "--web", "-w"])
        if (o.flags.has(f)) found.push(`\`${f}\` skips the title and body checks`)
      if (o.title === undefined) found.push("there is no `--title`")
      if (o.body === undefined && o.bodyFile === undefined) found.push("there is no `--body-file`")
      if (!reviewed(cwd))
        found.push("no `start-review` on this branch reviewed its head or a commit below it")
    }
    if ([o.title, o.body, o.bodyFile].includes(DYNAMIC) || o.bodyFile === "-") {
      found.push(
        "the title or body is built when the command runs: pass a literal `--title` and `--body-file`",
      )
      continue
    }
    if (o.title !== undefined)
      found.push(...titleRule(o.title).problems.map((p) => `the title ${p}`))
    let body = o.body
    if (o.bodyFile !== undefined) {
      try {
        body = readFileSync(resolve(cwd, o.bodyFile), "utf8")
      } catch {
        found.push(`the body file \`${o.bodyFile}\` cannot be read`)
        continue
      }
    }
    const issue = o.title === undefined ? undefined : titleRule(o.title).issue
    if (body !== undefined) found.push(...bodyRule(body, issue).map((p) => `the body ${p}`))
  }
  return found
}

/** The hook's output for a Bash call's input, or undefined to let it run. */
export function prCreateCheck(input) {
  const command = String(input?.tool_input?.command ?? "")
  if (!/\bgh\s+pr\s+(create|edit)\b/.test(command)) return undefined
  const found = problems(command, input?.cwd ?? process.cwd())
  if (!found.length) return undefined
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: [
        "This PR breaks the team's PR rules:",
        ...found.map((p) => `- ${p}`),
        "The create-pr skill writes a PR that passes them.",
      ].join("\n"),
    },
  }
}
