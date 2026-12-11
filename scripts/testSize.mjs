/**
 * The cap on a test file's length from .claude/skills/write-tests. A file already over it may
 * shrink but not grow, so the cap holds for new and changed tests without a sweep of the old ones.
 * debt-check applies it to every package.
 */

export const MAX_TEST_LINES = 600

const TEST_FILE = /^packages\/.+\.(test|spec|e2e)\.(tsx?|[cm]?js)$/

/** Lines in a file's text, as `wc -l` counts them for a file that ends in a newline. */
export const countLines = (text) =>
  text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0

/**
 * Each test file a change leaves over the cap and longer than it was at the base. rows are
 * `git diff --name-status -M` lines; atBase and atHead count a path's lines at each side.
 */
export function oversizedTests(rows, atBase, atHead) {
  return rows.flatMap((row) => {
    const [status, from, to = from] = row.split("\t")
    if (!status || status.startsWith("D") || !TEST_FILE.test(to)) return []
    const now = atHead(to)
    const was = status.startsWith("A") ? 0 : atBase(from)
    return now > MAX_TEST_LINES && now > was ? [{ file: to, now, was }] : []
  })
}
