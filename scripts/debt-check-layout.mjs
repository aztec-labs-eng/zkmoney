// debt-check's layout rules: the top-level folders of the refactor preamble's "Layout", and what a
// change adds to a folder that takes no new file.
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
