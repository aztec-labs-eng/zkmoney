// @vitest-environment node
/**
 * Every `localStorage` access in `src/` goes through the storage module, so the rollup partition
 * stays complete. Parsed, not grepped: comments and ordinary strings never count.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { describe, expect, it } from "vitest"

const SRC = fileURLToPath(new URL("../src/", import.meta.url))

const ALLOWED = new Set([
  "platform/storage/rollupStorage.ts",
  // Written by the bridge bundle, which boots without a profile and so without a partition.
  "platform/storage/handoffMaterial.ts",
  // Unreferenced by app code; its removal is a separate cleanup.
  "platform/auth/passkeyEnvironment.ts",
])

function* sourceFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) yield* sourceFiles(path)
    else if (/\.tsx?$/.test(entry)) yield path
  }
}

/** 1-based lines where executable code reaches `localStorage`. */
function localStorageAccesses(source: string, fileName = "sample.ts"): number[] {
  const file = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const lines: number[] = []
  const record = (node: ts.Node) =>
    lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
  const isComputedName = (node: ts.StringLiteral) =>
    (ts.isElementAccessExpression(node.parent) && node.parent.argumentExpression === node) ||
    ts.isComputedPropertyName(node.parent)
  const visit = (node: ts.Node) => {
    if (ts.isIdentifier(node) && node.text === "localStorage") record(node)
    else if (ts.isStringLiteral(node) && node.text === "localStorage" && isComputedName(node)) {
      record(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return lines
}

describe("localStorage stays inside the storage module", () => {
  it("finds no direct access outside the allowlist", () => {
    const offenders: string[] = []
    for (const path of sourceFiles(SRC)) {
      const name = relative(SRC, path)
      if (ALLOWED.has(name)) continue
      for (const line of localStorageAccesses(readFileSync(path, "utf8"), path)) {
        offenders.push(`${name}:${line}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it("reports code that reaches localStorage, however it is spelled", () => {
    expect(localStorageAccesses(`window.localStorage.getItem("k")`)).toEqual([1])
    expect(localStorageAccesses(`localStorage.setItem("k", "v")`)).toEqual([1])
    expect(localStorageAccesses(`globalThis["localStorage"]`)).toEqual([1])
    expect(localStorageAccesses(`const { ["localStorage"]: s } = globalThis`)).toEqual([1])
  })

  it("ignores comments and ordinary strings", () => {
    const sample = [
      "// stored in localStorage",
      "/* localStorage is the backing store */",
      `const s = "localStorage"`,
      `log("uses localStorage")`,
    ].join("\n")
    expect(localStorageAccesses(sample)).toEqual([])
  })
})
