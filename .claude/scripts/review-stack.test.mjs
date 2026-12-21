import assert from "node:assert/strict"
import { test } from "node:test"

import { issueOf, order, parseWorktrees } from "./review-stack.mjs"

test("a branch names a sub-issue only when it is a sibling", () => {
  const issues = ["ZKM-2", "ZKM-30"]
  assert.equal(issueOf("grego/zkm-30-stack", issues), "ZKM-30")
  assert.equal(issueOf("grego/ZKM-2", issues), "ZKM-2")
  assert.equal(issueOf("grego/zkm-3", issues), undefined)
  assert.equal(issueOf("main", issues), undefined)
})

test("worktrees without a branch or a directory are left out", () => {
  const porcelain = [
    "worktree /r\nHEAD aaa\nbranch refs/heads/main",
    "worktree /r/wt/a\nHEAD bbb\nbranch refs/heads/grego/zkm-2",
    "worktree /r/wt/b\nHEAD ccc\ndetached",
    "worktree /r/wt/c\nHEAD ddd\nbranch refs/heads/grego/zkm-3\nprunable gitdir points to a missing directory",
  ].join("\n\n")
  assert.deepEqual(parseWorktrees(porcelain), [
    { path: "/r", branch: "main" },
    { path: "/r/wt/a", branch: "grego/zkm-2" },
  ])
})

test("a stack runs bottom first, each PR based on the member just below it", () => {
  const m = (issue) => ({ path: `/wt/${issue}`, branch: issue.toLowerCase(), issue })
  const [a, b, c, d] = [m("ZKM-9"), m("ZKM-5"), m("ZKM-7"), m("ZKM-3")]
  // a sits under b, and b under c. d is a parallel PR on the trunk.
  const history = new Map([
    [b, [a]],
    [c, [a, b]],
  ])
  const cases = [
    {
      name: "by ancestry",
      members: [c, d, b, a],
      isAncestor: (x, y) => (history.get(y) ?? []).includes(x),
      expected: [
        ["ZKM-3", "origin/main"],
        ["ZKM-9", "origin/main"],
        ["ZKM-5", "zkm-9"],
        ["ZKM-7", "zkm-5"],
      ],
    },
    {
      name: "two branches at one commit, by issue number",
      members: [b, d],
      isAncestor: () => true,
      expected: [
        ["ZKM-3", "origin/main"],
        ["ZKM-5", "zkm-3"],
      ],
    },
    {
      name: "an open PR's base over ancestry",
      members: [c, b],
      isAncestor: () => false,
      declared: new Map([["zkm-7", "zkm-5"]]),
      expected: [
        ["ZKM-5", "origin/main"],
        ["ZKM-7", "zkm-5"],
      ],
    },
  ]
  for (const { name, members, isAncestor, declared, expected } of cases) {
    const got = order(members, isAncestor, "origin/main", declared).map((w) => [w.issue, w.base])
    assert.deepEqual(got, expected, name)
  }
})
