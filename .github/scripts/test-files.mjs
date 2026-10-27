// Shared by test-growth.mjs and fail-first.mjs: the repo's test-file conventions and workspace lookup.
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

/** The suite a test file belongs to, or null when the path is not a test file. */
export const testKind = (path) => {
  if (/\.spec\.[cm]?[jt]sx?$/.test(path)) return "e2e"
  if (!/\.test\.[cm]?[jt]sx?$/.test(path)) return null
  if (/(^|\/)e2e\//.test(path)) return "e2e"
  if (/\.sandbox\.test\./.test(path)) return "sandbox"
  if (/\.(anvil|pg)\.test\./.test(path)) return "env"
  return "unit"
}

/** Test files plus the helpers, fixtures and setup they load. */
export const isTestSupport = (path) =>
  testKind(path) !== null || /(^|\/)(test|tests|e2e|fixtures|__[\w-]+__)\//.test(path)

/** `it(`, `test(` and `describe(` calls, modifiers such as `.skip` or `.each` included. */
export const CASE_RE = /(?<![\w.$])(?:it|test|describe)(?:\.\w+)*\s*\(/g

export const countCases = (lines) =>
  lines.reduce((n, line) => n + (line.match(CASE_RE)?.length ?? 0), 0)

/** Workspace members from pnpm-workspace.yaml, with each one's workspace dependencies. */
export const workspacePackages = (root) => {
  const yaml = readFileSync(join(root, "pnpm-workspace.yaml"), "utf8")
  const entries = [...yaml.matchAll(/^\s+-\s+["']?([^"'\s#]+)["']?/gm)].map((m) => m[1])
  const dirs = entries.flatMap((entry) => {
    if (!entry.endsWith("/*")) return [entry]
    const parent = entry.slice(0, -2)
    if (!existsSync(join(root, parent))) return []
    return readdirSync(join(root, parent), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => `${parent}/${d.name}`)
  })
  return dirs
    .filter((dir) => existsSync(join(root, dir, "package.json")))
    .map((dir) => {
      const manifest = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"))
      const all = {
        ...manifest.dependencies,
        ...manifest.devDependencies,
        ...manifest.optionalDependencies,
      }
      return {
        dir,
        name: manifest.name,
        test: manifest.scripts?.test ?? "",
        build: Boolean(manifest.scripts?.build),
        deps: Object.keys(all).filter((k) => String(all[k]).startsWith("workspace:")),
      }
    })
}

/** The workspace member that owns a path: the one with the longest matching directory. */
export const packageFor = (path, packages) =>
  packages
    .filter((p) => path.startsWith(`${p.dir}/`))
    .sort((a, b) => b.dir.length - a.dir.length)[0] ?? null

export const git = (args, cwd) =>
  execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

/** `git diff --name-status` as [{ status, path }], renames split into a delete and an add. */
export const changedFiles = (base, head, cwd) =>
  git(["diff", "--no-renames", "--name-status", base, head], cwd)
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [status, path] = line.split("\t")
      return { status: status[0], path }
    })
    .filter((f) => !f.path.startsWith("vendor/"))

export const annotate = (level, message, props = {}) => {
  const attrs = Object.entries(props)
    .map(([k, v]) => `${k}=${String(v).replace(/[,:\n]/g, " ")}`)
    .join(",")
  console.log(`::${level}${attrs ? ` ${attrs}` : ""}::${message.replace(/\n/g, "%0A")}`)
}
