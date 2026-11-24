// debt-check's layout rules: the top-level folders of the refactor preamble's "Layout", the modules a
// source file imports, what platform/ may import, and what a change adds to a folder that takes no
// new file.
// Tests: `node --test scripts/debt-check-layout.test.mjs`.

// The top-level folders the preamble's Layout block names: the `name/` that opens each line, and
// every name on a line that holds only folder names.
export function layoutFolders(preamble) {
  const block = /## Layout[\s\S]*?```\n([\s\S]*?)```/.exec(preamble)?.[1]
  if (!block) return new Set()
  return new Set(
    block
      .split("\n")
      .flatMap((line) =>
        /^(\w+\/\s*)+$/.test(line) ? line.trim().split(/\s+/) : [/^\w+\//.exec(line)?.[0]],
      )
      .filter(Boolean)
      .map((name) => name.slice(0, -1)),
  )
}

// Each file a change adds to one of the `closed` folders, from `git diff --name-status -M` rows: an
// added file, or one renamed in from outside them.
export function addedTo(closed, rows) {
  const inClosed = (file) => closed.some((dir) => file.startsWith(dir))
  return rows.flatMap((row) => {
    const [status, from, to] = row.split("\t")
    if (status === "A" && inClosed(from)) return [from]
    if (status?.startsWith("R") && inClosed(to) && !inClosed(from)) return [to]
    return []
  })
}

// The module each import, export-from or import() in a source file's text names, type-only ones
// included. An import() of a template literal with no expression names its module as a string does.
const IMPORT =
  /(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']|import\(\s*(?:["']([^"']+)["']|`([^`$]+)`)\s*\)|import\s+["']([^"']+)["']/g
export function importSpecs(text) {
  return [...text.matchAll(IMPORT)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4])
}

// The module each `declare module` in a source file's text augments. An augmentation depends on that
// module as an import does, so platform/'s rule counts it.
export function augmentedModules(text) {
  return [...text.matchAll(/declare\s+module\s+["']([^"']+)["']/g)].map((m) => m[1])
}

// Whether an import from a web-wallet platform/ file, resolved to the repository path `target`,
// breaks "platform/ imports only platform/": it reaches web-wallet code outside platform/, or any
// wallet-features file, whose folders join the features' ranked graph.
export function leavesPlatform(target, { src, features }) {
  if (target.startsWith(`${features}/`)) return true
  return target.startsWith(`${src}/`) && !target.startsWith(`${src}/platform/`)
}
