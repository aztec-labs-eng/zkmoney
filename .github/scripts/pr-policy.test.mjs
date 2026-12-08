import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, proseWords, reachesMain } from "./pr-policy.mjs"

const DIAGRAM =
  '<img src="https://api.capy.ai/pr-assets/abc.png" width="720" alt="Before and after">'
const CAPY_BADGE =
  '<a href="https://capy.ai/thread/jam_1"><picture><source srcset="https://capy.ai/badge/accent-dark.svg"><img alt="Open in Capy" src="https://capy.ai/badge/accent-light.svg"></picture></a>'
const BODY = `## Motivation\n\nThe gate reads the score.\n\n## Approach\n\n${DIAGRAM}\n\n## Changes\n\n- A check.\n\nPart of ZKM-2411`

/** A PR that passes every rule, with overrides. */
const facts = ({ pr, ...over } = {}) => ({
  pr: {
    number: 7,
    title: "ci: check PR shape (ZKM-2413)",
    body: BODY,
    labels: [],
    base: { ref: "main" },
    stack: { id: 1, number: 9 },
    assignees: [{ login: "engineer", type: "User" }],
    ...pr,
  },
  files: [{ filename: "internal-docs/a.md", status: "added", additions: 10, deletions: 0 }],
  tree: new Set([
    "internal-docs",
    "internal-docs/a.md",
    "internal-docs/b.md",
    "packages/x/package.json",
    "packages/x/README.md",
  ]),
  markdown: {
    "internal-docs/a.md": "See [b](b.md#part) and [site](https://zk.money) and [home](/docs/x).",
  },
  claudeMd: "word ".repeat(1200),
  parent: "ZKM-2411",
  diagram: true,
  duplicates: [],
  siblings: [{ number: 8, stackId: 1 }],
  reachesMain: true,
  ...over,
})

const failing = (rows) => rows.filter((r) => r.ok === false).map((r) => r.rule)

test("a PR that follows every rule passes each one", () => {
  const rows = evaluate(facts())
  assert.deepEqual(failing(rows), [])
  assert.equal(rows.length, 11)
})

test("each broken rule fails only its own line", () => {
  const big = { filename: "src/a.ts", status: "modified", additions: 700, deletions: 101 }
  const cases = [
    ["no issue suffix", { pr: { title: "ci: check PR shape" } }, ["title"]],
    ["not conventional", { pr: { title: "Check PR shape (ZKM-2413)" } }, ["title"]],
    ["issue without parent", { parent: null }, ["linear parent"]],
    ["issue without a diagram", { diagram: false }, ["linear diagram"]],
    ["issue in another PR", { duplicates: [5] }, ["unique issue"]],
    ["missing heading", { pr: { body: BODY.replace("## Approach", "## How") } }, ["body"]],
    ["only a badge image", { pr: { body: BODY.replace(DIAGRAM, CAPY_BADGE) } }, ["body"]],
    ["too many words", { pr: { body: `${BODY}\n\n${"word ".repeat(400)}` } }, ["body"]],
    ["merge checklist", { pr: { body: `${BODY}\n\n## Required before merging\n` } }, ["body"]],
    ["tool footer", { pr: { body: `${BODY}\n\nGenerated with [Tool](https://x)` } }, ["body"]],
    ["801 changed lines", { files: [big] }, ["size"]],
    [
      "801 lines, with deletions inside a file",
      { files: [{ ...big, status: "modified", additions: 0, deletions: 801 }] },
      ["size"],
    ],
    ["stacked by hand", { pr: { base: { ref: "feat" }, stack: null }, siblings: [] }, ["stack"]],
    ["unstacked PR into main with a sibling", { pr: { stack: null } }, ["stack", "siblings"]],
    ["sibling in another stack", { siblings: [{ number: 8, stackId: 2 }] }, ["siblings"]],
    ["no assignee", { pr: { assignees: [] } }, ["assignee"]],
    [
      "bot assignee",
      { pr: { assignees: [{ login: "engineer" }, { login: "capy-ai[bot]", type: "Bot" }] } },
      ["assignee"],
    ],
    [
      "Markdown outside docs",
      { files: [{ filename: "src/NOTES.md", status: "added", additions: 1, deletions: 0 }] },
      ["docs"],
    ],
    ["broken link", { markdown: { "internal-docs/a.md": "[c](./c.md)" } }, ["docs"]],
    ["long CLAUDE.md", { claudeMd: "word ".repeat(1201) }, ["CLAUDE.md size"]],
  ]
  for (const [name, over, rules] of cases)
    assert.deepEqual(failing(evaluate(facts(over))), rules, name)
})

test("each allowed shape passes", () => {
  const cases = [
    [
      "large-pr label",
      {
        pr: { labels: [{ name: "large-pr" }] },
        files: [{ filename: "a.ts", status: "modified", additions: 900, deletions: 0 }],
      },
    ],
    [
      "generated files",
      {
        files: [
          "pnpm-lock.yaml",
          "packages/contracts/src/artifacts/Deposit.ts",
          "packages/contracts/pinned/pins.json",
          "x/__snapshots__/a.snap",
        ].map((filename) => ({ filename, status: "modified", additions: 900, deletions: 900 })),
      },
    ],
    ["stack member", { pr: { base: { ref: "feat" } } }],
    ["lone PR into main", { pr: { stack: null }, siblings: [] }],
    [
      "deleted files",
      { files: [{ filename: "a.ts", status: "removed", additions: 0, deletions: 18000 }] },
    ],
    [
      "README in any directory",
      {
        files: [
          { filename: "iac/websites/README.md", status: "added", additions: 1, deletions: 0 },
        ],
      },
    ],
    [
      "Claude Code files",
      {
        files: [
          ".claude/skills/a/SKILL.md",
          ".claude/agents/a.md",
          ".claude/review/team-rules.md",
        ].map((filename) => ({ filename, status: "added", additions: 1, deletions: 0 })),
      },
    ],
    [
      "product docs pages and the security policy",
      {
        files: ["packages/docs/content/a.md", ".github/SECURITY.md"].map((filename) => ({
          filename,
          status: "renamed",
          additions: 0,
          deletions: 0,
        })),
      },
    ],
    ["link in code", { markdown: { "internal-docs/a.md": "`[c](c.md)`\n\n```\n[d](d.md)\n```" } }],
  ]
  for (const [name, over] of cases) assert.deepEqual(failing(evaluate(facts(over))), [], name)
})

test("a PR into a long-lived branch or one that does not lead to main is skipped and passes", () => {
  const cases = [
    ["v6", false, "skipped: long-lived base `v6`"],
    ["claude/mobile-app-revival-53e3aa", true, "skipped: long-lived base"],
    ["feat", false, "skipped: the base `feat` does not lead to main"],
  ]
  for (const [ref, reachesMain, reason] of cases) {
    const rows = evaluate(facts({ pr: { base: { ref }, title: "wip" }, reachesMain }))
    assert.deepEqual(
      rows.map((r) => [r.rule, r.ok]),
      [["scope", null]],
      ref,
    )
    assert.ok(rows[0].reason.startsWith(reason), ref)
  }
})

test("a base leads to main only through a chain of open PRs that ends at main", () => {
  const open = {
    "a": ["main"],
    "b": ["a"],
    "c": ["d"],
    "d": ["c"],
    "e": ["next", "a"],
    "next": ["main"],
    "claude/mobile-app-revival-1": ["main"],
    "f": ["claude/mobile-app-revival-1"],
  }
  const basesOf = (branch) => open[branch] ?? []
  const cases = [
    ["main", true],
    ["a", true],
    ["b", true],
    ["e", true],
    ["next", false],
    ["f", false],
    ["c", false],
  ]
  for (const [base, expected] of cases) assert.equal(reachesMain(base, basesOf), expected, base)
})

test("outages skip the rules they block instead of failing them", () => {
  const rows = evaluate(
    facts({
      parent: undefined,
      diagram: undefined,
      duplicates: undefined,
      siblings: undefined,
      files: null,
    }),
  )
  assert.deepEqual(
    rows.filter((r) => r.ok === null).map((r) => r.rule),
    ["linear parent", "linear diagram", "unique issue", "siblings", "docs"],
  )
})

test("without GitHub's file list the size rule counts every line", () => {
  const pr = { additions: 900, deletions: 0 }
  assert.deepEqual(failing(evaluate(facts({ pr, files: null }))), ["size"])
})

test("prose words skip code, images, tags, URLs and issue links", () => {
  const body = [
    "## Motivation",
    "One two `three four` five.",
    "```ts\nconst a = b\n```",
    "![alt words](https://x/a.png) <!-- hidden words --> [six](https://x/y) https://x/z",
    DIAGRAM,
    "Closes https://linear.app/x/issue/ZKM-1",
    "Part of ZKM-2",
    "Part of the boot path reads.",
  ].join("\n")
  assert.equal(proseWords(body), 11)
})
