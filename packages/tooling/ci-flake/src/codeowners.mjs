import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"

const CODEOWNERS_PATHS = [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]

function patternRegex(pattern) {
  const anchored = pattern.startsWith("/") || pattern.slice(0, -1).includes("/")
  const body = pattern
    .replace(/^\//, "")
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\?/g, "[^/]")
    .replace(/\u0000/g, ".*")
  // A directory pattern owns everything below it.
  const tail = pattern.endsWith("/") ? ".*" : "(/.*)?"
  return new RegExp(`${anchored ? "^" : "(^|/)"}${body}${tail}$`)
}

/** CODEOWNERS rules in file order; the last rule that matches a path owns it. */
export function parseCodeowners(text) {
  return text
    .split("\n")
    .map((line) => line.replace(/#.*/, "").trim())
    .filter(Boolean)
    .map((line) => {
      const [pattern, ...owners] = line.split(/\s+/)
      return {
        regex: patternRegex(pattern),
        owners: owners.map((owner) => owner.replace(/^@/, "")),
      }
    })
}

export function loadCodeowners(root) {
  const path = CODEOWNERS_PATHS.map((file) => resolve(root, file)).find(existsSync)
  return path ? parseCodeowners(readFileSync(path, "utf8")) : []
}

export function codeownersFor(rules, path) {
  if (!path) return []
  return rules.findLast((rule) => rule.regex.test(path))?.owners ?? []
}
