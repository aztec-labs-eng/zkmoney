// The module a `vi.mock` names, for debt-check's vi-mock rule. A workspace package's specifier names
// the package's directory, so a package that takes a new name stays the same module. Tests:
// `node --test scripts/debt-check-mocks.test.mjs`.

/** Each package's directory by its name, from `git grep '"name": "' <rev> -- <manifests>` rows. */
export function packageDirs(rows) {
  const dirs = new Map()
  for (const row of rows) {
    const m = /^[^:]+:(.+)\/package\.json:  "name": "([^"]+)"/.exec(row)
    if (m) dirs.set(m[2], m[1])
  }
  return dirs
}

/** The repo path `spec` names when a package in `dirs` owns it, or `spec` itself. */
export function packagePath(spec, dirs) {
  for (const [name, dir] of dirs)
    if (spec === name || spec.startsWith(`${name}/`)) return dir + spec.slice(name.length)
  return spec
}
