import assert from "node:assert/strict"
import { test } from "node:test"
import { changesIn, ratchetCounts, rises } from "./debtTags.mjs"

const F = "packages/web-wallet/src/a.ts"
const CODE = "export const a = 1\nexport const b = 2\n"
const tag = (rule, issue = "ZKM-1") => `// eslint-disable-next-line ${rule} -- ${issue}`
// One `git diff -U0` hunk: HEAD lines from `start` become `added`, replacing `removed`.
const hunk = (start, added, removed = []) =>
  `@@ -1,${removed.length} +${start},${added.length} @@\n` +
  [...removed.map((l) => `-${l}`), ...added.map((l) => `+${l}`)].join("\n") + "\n"
const diff = (...hunks) => `--- a/${F}\n+++ b/${F}\n${hunks.join("")}`
const ratchet = (base, head, changes) => {
  const { before, after } = ratchetCounts(new Map([[F, base]]), new Map([[F, head]]), changesIn(changes))
  return rises(before, after)
}

test("a new rule's tags over old lines do not count, though the issue's count rises", () => {
  assert.deepEqual(ratchet(CODE, `${tag("local/new")}\n${CODE}`, diff(hunk(1, [tag("local/new")]))), [])
})

test("a new rule's tag over a line the change adds counts", () => {
  const added = [tag("local/new"), "export const c = 3"]
  assert.deepEqual(ratchet(CODE, `${CODE}${added.join("\n")}\n`, diff(hunk(3, added))), [["ZKM-1", 0, 1]])
})

test("an existing rule's new tag over an old line does not count", () => {
  const base = `${tag("no-restricted-syntax")}\n${CODE}`
  const head = `${tag("no-restricted-syntax")}\nexport const a = 1\n${tag("no-restricted-syntax")}\nexport const b = 2\n`
  assert.deepEqual(ratchet(base, head, diff(hunk(3, [tag("no-restricted-syntax")]))), [])
})

test("an existing rule's tag over a line the change adds counts", () => {
  const base = `${tag("no-restricted-syntax")}\n${CODE}`
  const added = [tag("no-restricted-syntax"), "export let c = 3"]
  assert.deepEqual(ratchet(base, `${base}${added.join("\n")}\n`, diff(hunk(4, added))), [["ZKM-1", 1, 2]])
})

test("a pure move adds no counted tags", () => {
  const moved = "packages/web-wallet/src/b.ts"
  const text = `${tag("no-restricted-syntax")}\n${CODE}`
  const rename = `diff --git a/${F} b/${moved}\nsimilarity index 100%\nrename from ${F}\nrename to ${moved}\n`
  const { before, after } = ratchetCounts(new Map([[F, text]]), new Map([[moved, text]]), changesIn(rename))
  assert.deepEqual(rises(before, after), [])
})

test("a kept tag over an edited line counts once", () => {
  const base = `${tag("no-restricted-syntax")}\nexport let a = 1\n`
  const head = `${tag("no-restricted-syntax")}\nexport let a = 2\n`
  assert.deepEqual(ratchet(base, head, diff(hunk(2, ["export let a = 2"], ["export let a = 1"]))), [])
})

test("an edited tag over an old line still counts, so it frees no room for new debt", () => {
  const base = `${tag("no-restricted-syntax")}\n${CODE}`
  const edited = `${tag("no-restricted-syntax")} for now`
  const added = [tag("no-restricted-syntax"), "export let c = 3"]
  const head = `${edited}\n${CODE}${added.join("\n")}\n`
  const changes = diff(hunk(1, [edited], [tag("no-restricted-syntax")]), hunk(4, added))
  assert.deepEqual(ratchet(base, head, changes), [["ZKM-1", 1, 2]])
})

test("a disable silences the next code line, past a comment", () => {
  // The hunk deletes a line, so its comment lines change; the old line below them does not.
  const base = `export const gone = 0\n${CODE}`
  const head = `${tag("local/new")}\n// why\n${CODE}`
  const changes = diff(hunk(1, [tag("local/new"), "// why"], ["export const gone = 0"]))
  assert.deepEqual(ratchet(base, head, changes), [])
})

test("a hunk that changes only comments or layout adds no code line", () => {
  const old = "  run(() => x, 1) // debt-check-ignore: ZKM-1"
  const added = [`  ${tag("local/new")}`, "  run(() => x, 1)"]
  assert.deepEqual(ratchet(`${old}\n`, `${added.join("\n")}\n`, diff(hunk(1, added, [old]))), [])
  const reflowed = ["    : // eslint-disable-next-line local/new -- ZKM-1", "      run(() => x, 1)"]
  const base = "    : run(() => x, 1)\n"
  assert.deepEqual(ratchet(base, `${reflowed.join("\n")}\n`, diff(hunk(1, reflowed, [base.trim()]))), [])
  const rewritten = [`  ${tag("local/new")}`, "  run(() => y, 1)"]
  assert.deepEqual(ratchet(`${old}\n`, `${rewritten.join("\n")}\n`, diff(hunk(1, rewritten, [old]))), [
    ["ZKM-1", 0, 1],
  ])
})

test("a trailing comma is layout, so a reflow that adds one changes no code", () => {
  const was = "export const a = f((x) => {\n  run(x)\n}, [y])"
  const now = ["export const a = f(", "  (x) => {", "    run(x)", "  },", "  [y],", ")"]
  const changes = changesIn(diff(hunk(1, now, was.split("\n"))))
  assert.deepEqual(now.map((_, i) => changes.code(F, i + 1)), now.map(() => false))
  const call = changesIn(diff(hunk(1, ["f(a, b)"], ["f(a)"])))
  assert.equal(call.code(F, 1), true)
})

test("a changed string is changed code, spaces and slashes included", () => {
  for (const [was, now] of [
    ['export const a = "bad request"', 'export const a = "badrequest"'],
    ['export const a = "https://a.example/x"', 'export const a = "https://a.example/y"'],
    ["export const a = `${n} /* x */ items`", "export const a = `${n} /* y */ items`"],
  ]) {
    const added = [tag("local/new"), now]
    assert.deepEqual(ratchet(`${was}\n`, `${added.join("\n")}\n`, diff(hunk(1, added, [was]))), [["ZKM-1", 0, 1]], now)
  }
})

test("a base tag over a line is claimed once, however many edited tags sit over it", () => {
  const base = `${tag("no-restricted-syntax")}\n${CODE}`
  const head = `${tag("no-restricted-syntax")} edited\n${tag("no-restricted-syntax")} again\n${CODE}`
  const changes = diff(hunk(1, [`${tag("no-restricted-syntax")} edited`, `${tag("no-restricted-syntax")} again`], [tag("no-restricted-syntax")]))
  assert.deepEqual(ratchet(base, head, changes), [])
  const { after } = ratchetCounts(new Map([[F, base]]), new Map([[F, head]]), changesIn(changes))
  assert.equal(after.get("ZKM-1"), 1)
})

const totalOf = (base, head, changes) =>
  ratchetCounts(new Map([[F, base]]), new Map([[F, head]]), changesIn(changes)).total

test("a tag moved to another issue keeps its place in the total, and its new issue does not rise", () => {
  const base = `${tag("local/new", "ZKM-1")}\n${CODE}`
  const head = `${tag("local/new", "ZKM-2")}\n${CODE}`
  const changes = diff(hunk(1, [tag("local/new", "ZKM-2")], [tag("local/new", "ZKM-1")]))
  assert.deepEqual(ratchet(base, head, changes), [])
  assert.equal(totalOf(base, head, changes), 1)
})

test("a tag over a line the base had untagged adds nothing to the total", () => {
  assert.equal(totalOf(CODE, `${tag("local/new")}\n${CODE}`, diff(hunk(1, [tag("local/new")]))), 0)
  const added = [tag("local/new"), "export const c = 3"]
  assert.equal(totalOf(CODE, `${CODE}${added.join("\n")}\n`, diff(hunk(3, added))), 1)
})

test("a tag added beside a kept tag over an old line adds nothing", () => {
  const base = `${tag("local/a")}\n${CODE}`
  const head = `${tag("local/a")}\n${tag("local/b", "ZKM-2")}\n${CODE}`
  const changes = diff(hunk(2, [tag("local/b", "ZKM-2")]))
  assert.deepEqual(ratchet(base, head, changes), [])
  assert.equal(totalOf(base, head, changes), 1)
})

test("a tag in a layout-only hunk keeps its base count when the hunk's line count changes", () => {
  const base = `if (x) f(a, b)\n${tag("local/a")}\n${CODE}`
  const added = ["if (x)", "  f(a, b)", `  ${tag("local/a")}`, "  export const a = 1"]
  const head = `${added.join("\n")}\nexport const b = 2\n`
  const changes = diff(hunk(1, added, ["if (x) f(a, b)", tag("local/a"), "export const a = 1"]))
  const { before, after, total } = ratchetCounts(new Map([[F, base]]), new Map([[F, head]]), changesIn(changes))
  assert.deepEqual([before.get("ZKM-1"), after.get("ZKM-1"), total], [1, 1, 1])
})
