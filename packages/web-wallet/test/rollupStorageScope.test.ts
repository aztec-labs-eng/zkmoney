// @vitest-environment node
/**
 * Every `localStorage` access in `src/` goes through the storage module, so the rollup partition
 * stays complete. Parsed, not grepped: comments, ordinary strings, types and member names never
 * count.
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
  // Full-site reset clears every partition, and `/reset` boots without a profile.
  "platform/storage/clearSiteData.ts",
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
  // A shorthand `{ localStorage }` reads the global, so it is not a member name.
  const isMemberName = (node: ts.Identifier) =>
    (ts.isClassElement(node.parent) || ts.isObjectLiteralElementLike(node.parent)) &&
    !ts.isShorthandPropertyAssignment(node.parent) &&
    node.parent.name === node
  const isTypeOnly = (node: ts.Node) =>
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    (ts.isTypeNode(node) && !ts.isExpressionWithTypeArguments(node))
  const visit = (node: ts.Node) => {
    if (isTypeOnly(node)) return
    if (ts.isIdentifier(node) && node.text === "localStorage" && !isMemberName(node)) record(node)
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
    expect(localStorageAccesses(`const { localStorage } = window`)).toEqual([1])
    expect(localStorageAccesses(`const { localStorage: s } = self`)).toEqual([1])
    expect(localStorageAccesses(`use({ localStorage })`)).toEqual([1])
    expect(localStorageAccesses(`const deps = { localStorage: () => localStorage }`)).toEqual([1])
    expect(localStorageAccesses(`typeof localStorage === "undefined"`)).toEqual([1])
    expect(localStorageAccesses(`class A extends (localStorage as never) {}`)).toEqual([1])
    // Any receiver counts: a static scan can't tell `deps` from `window`.
    expect(localStorageAccesses(`deps.localStorage().clear()`)).toEqual([1])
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

  it("ignores types and member names", () => {
    const sample = [
      "interface Deps { localStorage(): Storage }",
      `type Kind = "files" | "localStorage"`,
      "type S = typeof localStorage",
      "let deps: { localStorage: () => Storage } | undefined",
      "const s = window.sessionStorage as typeof localStorage",
      `const LABEL = { localStorage: "Sign-in and settings" }`,
      "class Fake { localStorage = null; get sessionStorage() { return null } }",
      "const o = { localStorage() { return null } }",
    ].join("\n")
    expect(localStorageAccesses(sample, "sample.tsx")).toEqual([])
  })
})
