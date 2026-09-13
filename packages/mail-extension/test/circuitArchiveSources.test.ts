import { afterEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { assertCircuitSourcesCurrent } from "./circuitArchiveSources"

const temporary: string[] = []
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true })
})

function fixture() {
  const base = mkdtempSync(join(tmpdir(), "circuit-source-guard-"))
  temporary.push(base)
  const current = join(base, "current")
  const foreign = join(base, "foreign", ".claude", "worktrees", "other")
  mkdirSync(current, { recursive: true })
  const main = "packages/contracts/circuits/example/src/main.nr"
  const library = "packages/contracts/contracts/libs/example/src/lib.nr"
  const put = (root: string, path: string, source: string) => {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, source)
    return file
  }
  return { base, current, foreign, main, library, put }
}

describe("circuit archive source provenance", () => {
  it("resolves foreign worktree paths into this checkout, including local contract libraries", () => {
    const f = fixture()
    f.put(f.current, f.main, "fn main() {}")
    f.put(f.current, f.library, "pub fn helper() {}")
    expect(
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "fn main() {}" },
          2: { path: join(f.foreign, f.library), source: "pub fn helper() {}" },
          3: { path: "std/lib.nr", source: "compiler-owned" },
          4: {
            path: "/home/compiler/.nargo/github.com/owner/repo/v1/src/lib.nr",
            source: "dependency",
          },
        },
        f.current,
      ),
    ).toBe(2)
  })

  it("cannot pass by reading matching bytes from an existing foreign checkout", () => {
    const f = fixture()
    const path = f.put(f.foreign, f.main, "old constraints")
    f.put(f.current, f.main, "new constraints")
    expect(() =>
      assertCircuitSourcesCurrent({ 1: { path, source: "old constraints" } }, f.current),
    ).toThrow("Stale circuit source")
  })

  it("does not skip one missing local file when another matches and the foreign file exists", () => {
    const f = fixture()
    f.put(f.current, f.main, "main")
    const missing = f.put(f.foreign, f.library, "library")
    expect(() =>
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "main" },
          2: { path: missing, source: "library" },
        },
        f.current,
      ),
    ).toThrow(`Missing repository circuit source: ${f.library}`)
  })

  it("checks modified repository contract libraries even when circuit sources match", () => {
    const f = fixture()
    f.put(f.current, f.main, "main")
    f.put(f.current, f.library, "updated dependency")
    expect(() =>
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "main" },
          2: { path: join(f.foreign, f.library), source: "old dependency" },
        },
        f.current,
      ),
    ).toThrow(`Stale circuit source: ${f.library}`)
  })

  it("checks repository-relative and relocated Windows compiler paths", () => {
    const f = fixture()
    f.put(f.current, f.main, "main")
    expect(assertCircuitSourcesCurrent({ 1: { path: f.main, source: "main" } }, f.current)).toBe(1)
    const path = `C:/build/checkout/${f.main}`.replaceAll("/", "\\")
    expect(assertCircuitSourcesCurrent({ 1: { path, source: "main" } }, f.current)).toBe(1)
  })

  it.each([undefined, null, [], {}, { 1: { path: "std/lib.nr", source: "stdlib" } }])(
    "cannot pass a missing, invalid, empty or external-only file map (%j)",
    (map) => expect(() => assertCircuitSourcesCurrent(map, fixture().current)).toThrow(),
  )

  it.each([
    null,
    { source: "missing path" },
    { path: "/other/packages/contracts/circuits/src/main.nr", source: null },
    { path: "/unrecognised/source.nr", source: "unknown mapping" },
    { path: "/other/packages/../../outside.nr", source: "traversal" },
    { path: "/other/packages/contracts/circuits/src/main.nr\0", source: "nul" },
  ])("rejects malformed or unmapped entries even alongside a valid source (%j)", (bad) => {
    const f = fixture()
    f.put(f.current, f.main, "main")
    expect(() =>
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "main" },
          2: bad,
        },
        f.current,
      ),
    ).toThrow()
  })

  it("rejects a local path that is a symlink to another checkout", () => {
    const f = fixture()
    const outside = f.put(f.foreign, f.main, "main")
    const local = join(f.current, f.main)
    mkdirSync(dirname(local), { recursive: true })
    symlinkSync(outside, local)
    expect(() =>
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "main" },
        },
        f.current,
      ),
    ).toThrow("outside this checkout")
  })

  it("rejects two compiler paths mapping to the same local source", () => {
    const f = fixture()
    f.put(f.current, f.main, "main")
    expect(() =>
      assertCircuitSourcesCurrent(
        {
          1: { path: join(f.foreign, f.main), source: "main" },
          2: { path: join(f.base, "another-checkout", f.main), source: "main" },
        },
        f.current,
      ),
    ).toThrow("Duplicate circuit source mapping")
  })
})
