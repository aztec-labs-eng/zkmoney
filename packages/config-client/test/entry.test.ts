/** The package root runs in a page, so nothing it loads may need Node. Only `/bake` may. */
import { readFileSync } from "node:fs"
import { isBuiltin } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { expect, it } from "vitest"

const PACKAGE_DIR = fileURLToPath(new URL("..", import.meta.url))

/** A workspace package's source for an export, as the `source` condition resolves it. */
function workspaceSource(spec: string): string | undefined {
  const match = /^(@obsidion\/[^/]+)(\/.+)?$/.exec(spec)
  if (!match) return undefined
  const [, name, subpath] = match
  const dir =
    name === "@obsidion/config-client" ? PACKAGE_DIR : join(PACKAGE_DIR, "node_modules", name!)
  const { exports } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"))
  return join(dir, exports[`.${subpath ?? ""}`].source)
}

/** Every Node module a source file loads, following its imports through workspace packages. */
function nodeModulesLoadedBy(entry: string): string[] {
  const seen = new Set<string>()
  const builtins: string[] = []
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    for (const [, spec] of readFileSync(file, "utf8").matchAll(
      /(?:from|import)\s*\(?\s*"([^"]+)"/g,
    )) {
      if (spec!.startsWith(".")) visit(resolve(dirname(file), spec!.replace(/\.js$/, ".ts")))
      else if (isBuiltin(spec!)) builtins.push(spec!)
      else {
        const source = workspaceSource(spec!)
        if (source) visit(source)
      }
    }
  }
  visit(join(PACKAGE_DIR, "src", entry))
  return builtins
}

it("loads no Node module from the package root", () => {
  expect(nodeModulesLoadedBy("index.ts")).toEqual([])
})

it("loads Node modules from /bake", () => {
  expect(nodeModulesLoadedBy("features/bake.ts")).toContain("node:fs")
})
