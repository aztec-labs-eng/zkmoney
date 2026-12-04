import assert from "node:assert/strict"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { test } from "node:test"
import { parseStack, readStacks, stackQueue, worktreeTitle } from "../src/stack.ts"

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
  const parsed = parseStack(JSON.stringify(stack))
  assert.deepEqual(parsed, stack)
  assert.equal(worktreeTitle(parsed.worktrees[1]), "ZKM-2413 · grego/b")
})

test("parseStack rejects a worktree without a base", () => {
  const bad = { ...stack, worktrees: [{ ...stack.worktrees[0], base: undefined }] }
  assert.throws(() => parseStack(JSON.stringify(bad)), /stack\.worktrees\[0\]\.base/)
})

test("parseStack rejects a file with no worktrees list", () => {
  assert.throws(() => parseStack(JSON.stringify({ umbrella: "ZKM-1" })), /stack\.worktrees/)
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
