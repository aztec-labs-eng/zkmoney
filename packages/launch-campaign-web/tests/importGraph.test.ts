import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
import { describe, expect, it } from "vitest"

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), "../src")

/** Every static import/re-export/`import()`/`require()` specifier a source file names. */
function specifiersOf(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      out.push(node.moduleSpecifier.text)
    }
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      out.push(node.arguments[0].text)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

/** Resolve a relative specifier to a file on disk under src/, trying the usual extensions. */
function resolveLocal(fromFile: string, spec: string): string | undefined {
  if (!spec.startsWith(".")) return undefined
  const base = resolve(dirname(fromFile), spec)
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    base.replace(/\.js$/, ".ts"),
  ]
  return candidates.find((c) => existsSync(c) && !c.endsWith("/"))
}

type Reach = { hitLocal: (path: string) => boolean; hitPackage: string | undefined }

/** Walk the static graph from `entries`, collecting the local files reached and whether any file
 * imports a package whose name matches `bannedPackage`. */
function reachFrom(entries: string[], bannedPackage?: RegExp): Reach {
  const seen = new Set<string>()
  const localReached = new Set<string>()
  let hitPackage: string | undefined
  const queue = [...entries]
  while (queue.length) {
    const file = queue.pop()!
    if (seen.has(file)) continue
    seen.add(file)
    for (const spec of specifiersOf(file)) {
      if (bannedPackage?.test(spec)) hitPackage ??= spec
      const local = resolveLocal(file, spec)
      if (local && !seen.has(local)) {
        localReached.add(local)
        queue.push(local)
      }
    }
  }
  return { hitLocal: (path) => [...localReached].some((f) => f.includes(path)), hitPackage }
}

describe("the campaign's import graph keeps its boundaries", () => {
  it("no module under src/registration/ reaches src/api/", () => {
    const entries = [
      "campaignAccount.ts",
      "campaignKeys.ts",
      "admissionLookup.ts",
      "walletBridge.ts",
      "handoff.ts",
      "accountServiceClient.ts",
      "siweMessage.ts",
      "registrationFee.ts",
      "walletSignIn.ts",
    ].map((f) => resolve(SRC, "registration", f))
    expect(reachFrom(entries).hitLocal(`${SRC}/api/`)).toBe(false)
  })

  it("the dev API entry fills the environment before the graph that reads it evaluates", () => {
    const dev = resolve(SRC, "api/dev.ts")
    // Evaluation follows import order, and the anchor resolves from process.env as it evaluates:
    // load .env after the graph and the dev API answers with a root the client never asked for.
    expect(specifiersOf(dev)[0]).toBe("./devEnv")
    expect(reachFrom([dev]).hitLocal("lib/eligibility/anchor")).toBe(true)
  })

  it("the API Lambda entry never reaches @obsidion/passkey-web", () => {
    const { hitPackage } = reachFrom(
      [resolve(SRC, "api/lambda.ts")],
      /^@obsidion\/passkey-web(\/|$)/,
    )
    expect(hitPackage).toBeUndefined()
  })
})
