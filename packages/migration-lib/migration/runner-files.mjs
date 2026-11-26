// Lists what a release source artifact copies from a built checkout, so that its runner runs without the checkout: the
// workspace packages that packages/app-e2e reaches through node_modules, the pnpm store entries they reach, and what
// they read by path (the compiled Noir targets and the root manifests). Prints checkout-relative paths, one per line,
// for tar's --files-from. Symlinks stay links, so the copy keeps the checkout's layout.
//
// Usage: node packages/migration-lib/migration/runner-files.mjs <built checkout>
import { existsSync, readdirSync, realpathSync } from "node:fs"
import { join, relative, sep } from "node:path"

const checkout = realpathSync(process.argv[2])
const store = join(checkout, "node_modules/.pnpm") + sep
const entries = new Set()
const packages = new Set()
const seen = new Set()

// The packages a node_modules directory links, scoped ones included.
const linked = (dir) =>
  existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => !name.startsWith("."))
        .flatMap((name) =>
          name.startsWith("@")
            ? readdirSync(join(dir, name)).map((s) => join(dir, name, s))
            : [join(dir, name)],
        )
    : []

const visit = (dir) => {
  let real
  try {
    real = realpathSync(dir)
  } catch {
    return
  }
  if (seen.has(real)) return
  seen.add(real)
  if (real.startsWith(store)) {
    const entry = real.slice(store.length).split(sep)[0]
    entries.add(entry)
    linked(join(store, entry, "node_modules")).forEach(visit)
  } else if (real.startsWith(checkout + sep)) {
    packages.add(relative(checkout, real))
    linked(join(real, "node_modules")).forEach(visit)
  }
}
visit(join(checkout, "packages/app-e2e"))

const noir = "vendor/oxide/noir-projects"
const targets = readdirSync(join(checkout, noir))
  .map((name) => `${noir}/${name}/target`)
  .filter((path) => existsSync(join(checkout, path)))
const paths = [
  "package.json",
  "pnpm-workspace.yaml",
  ...[...packages].sort(),
  ...[...entries].sort().map((entry) => `node_modules/.pnpm/${entry}`),
  // pnpm hoists every store package here, and a package that requires one it never declared resolves it here.
  "node_modules/.pnpm/node_modules",
  ...targets,
]
console.log(paths.join("\n"))
