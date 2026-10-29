import { readFileSync } from "node:fs"
import yaml from "js-yaml"

export const PATTERNS_FILE = ".test_patterns.yml"

const stripAnsi = (text) => text.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, "")

/**
 * The quarantine entries of `.test_patterns.yml`. ci3 reads the same file: its `retry: true` entry
 * is the gate that lets ci3 retry a unit, so it is not a quarantine entry.
 */
export function loadPatterns(file) {
  const document = yaml.load(readFileSync(file, "utf8")) ?? {}
  return (document.tests ?? [])
    .filter((entry) => entry.retry !== true)
    .map((entry) =>
      // YAML reads an unquoted date as a Date; the report carries the date as written.
      entry.expires instanceof Date
        ? { ...entry, expires: entry.expires.toISOString().slice(0, 10) }
        : entry,
    )
}

/** Returns the first entry whose regex matches the test id and whose error_regex matches the evidence. */
export function matchPattern(patterns, id, evidence) {
  const plain = stripAnsi(evidence ?? "")
  return (
    patterns.find(
      (entry) =>
        new RegExp(entry.regex).test(id) &&
        (!entry.error_regex || new RegExp(entry.error_regex, "m").test(plain)),
    ) ?? null
  )
}

export { stripAnsi }
