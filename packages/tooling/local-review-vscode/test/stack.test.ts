import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { test } from "node:test"
import { parseStack, readStacks, reviewChoices, stackHeader, stackQueue } from "../src/stack.ts"

const stack = {
  umbrella: "ZKM-2411",
  title: "Agent governance",
  updatedAt: "2026-12-04T10:00:00Z",
  worktrees: [
    { path: "/repo/.claude/worktrees/a", branch: "grego/a", issue: "ZKM-2412", base: "origin/main" },
    { path: "/repo/.claude/worktrees/b", branch: "grego/b", issue: "ZKM-2413", base: "grego/a" },
  ],
}

test("parseStack keeps the worktrees in stack order", () => {
  assert.deepEqual(parseStack(JSON.stringify(stack)), stack)
})

test("parseStack rejects a bad stack file and names the field", () => {
  const cases: [unknown, RegExp][] = [
    [
      { ...stack, worktrees: [{ ...stack.worktrees[0], base: undefined }] },
      /stack\.worktrees\[0\]\.base/,
    ],
    [{ umbrella: "ZKM-1" }, /stack\.worktrees/],
  ]
  for (const [input, field] of cases) {
    assert.throws(() => parseStack(JSON.stringify(input)), field)
  }
})

test("readStacks lists every json file and says why a broken one is unreadable", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lpr-stacks-"))
  try {
    fs.writeFileSync(path.join(dir, "ZKM-2411.json"), JSON.stringify(stack))
    fs.writeFileSync(path.join(dir, "ZKM-9.json"), "{")
    fs.writeFileSync(path.join(dir, "notes.txt"), "")
    const found = readStacks(dir)
    assert.deepEqual(found.map((s) => path.basename(s.file)), ["ZKM-2411.json", "ZKM-9.json"])
    assert.equal(found[0].stack?.umbrella, "ZKM-2411")
    assert.ok(found[1].error)
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})

test("readStacks returns nothing when the directory does not exist", () => {
  assert.deepEqual(readStacks(path.join(os.tmpdir(), "lpr-no-such-dir")), [])
})

test("stackQueue walks worktrees in stack order, then files, then lines", () => {
  const t = (filePath: string, startLine: number) => ({ filePath, startLine })
  const queue = stackQueue([
    [t("b.ts", 1), t("a.ts", 9), t("a.ts", 2)],
    [],
    [t("a.ts", 0)],
  ])
  assert.deepEqual(
    queue.map((q) => [q.section, q.thread.filePath, q.thread.startLine]),
    [
      [0, "a.ts", 2],
      [0, "a.ts", 9],
      [0, "b.ts", 1],
      [2, "a.ts", 0],
    ],
  )
})

test("the Review picker groups worktrees by umbrella, newest stack first", () => {
  const older = {
    ...stack,
    umbrella: "ZKM-1",
    title: "",
    updatedAt: "2026-12-01T00:00:00Z",
    worktrees: [{ ...stack.worktrees[0], path: "/repo/.claude/worktrees/gone", issue: "ZKM-2" }],
  }
  const worktrees = [
    { path: "/repo", branch: "main" },
    { path: "/repo/.claude/worktrees/a", branch: "grego/a" },
    { path: "/repo/.claude/worktrees/b", branch: "grego/b" },
    { path: "/repo/.claude/worktrees/c", branch: "grego/c" },
  ]
  const stacks = [
    { file: "/s/ZKM-1.json", stack: older },
    { file: "/s/ZKM-2411.json", stack },
    { file: "/s/ZKM-9.json", error: "bad JSON" },
  ]
  const rows = reviewChoices("/repo", worktrees, stacks, { root: "/repo/.claude/worktrees/b" })
  const show = (c: (typeof rows)[number]) =>
    c.kind === "heading"
      ? `-- ${c.label}`
      : c.kind === "stack"
        ? `stack ${c.stack.umbrella}`
        : c.kind === "unreadable"
          ? `unreadable ${c.file}`
          : `worktree ${c.root}${c.issue ? ` ${c.issue}` : ""}${c.current ? " current" : ""}`
  assert.deepEqual(rows.map(show), [
    "worktree /repo",
    "-- ZKM-2411 · Agent governance",
    "stack ZKM-2411",
    "worktree /repo/.claude/worktrees/a ZKM-2412",
    "worktree /repo/.claude/worktrees/b ZKM-2413 current",
    "-- ZKM-1",
    "stack ZKM-1",
    "-- Other worktrees",
    "worktree /repo/.claude/worktrees/c",
    "-- Unreadable stack files",
    "unreadable /s/ZKM-9.json",
  ])
  assert.equal(stackHeader(stack), "ZKM-2411 · 2 PRs")
})
