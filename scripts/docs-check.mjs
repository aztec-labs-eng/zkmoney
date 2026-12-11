import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, statSync } from "node:fs"
import { posix } from "node:path"

const root = process.argv[2] ?? process.cwd()
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean)
const files = new Set(tracked)
const dirs = new Set()
for (const f of tracked) { let d = posix.dirname(f); while (d !== "." && !dirs.has(d)) { dirs.add(d); d = posix.dirname(d) } }
const inTree = (p) => files.has(p) || dirs.has(p) || (p.startsWith("vendor/") && existsSync(posix.join(root, p)))

const outsideFences = (md) => md.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "")
function slug(text) {
  return text.trim().toLowerCase().replace(/<[^>]+>/g, "").replace(/[`*_~]/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s/g, "-")
}
const anchorCache = new Map()
function anchors(path) {
  if (anchorCache.has(path)) return anchorCache.get(path)
  const text = outsideFences(readFileSync(posix.join(root, path), "utf8"))
  const seen = new Map(), out = new Set()
  for (const m of text.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const s = slug(m[1]); const n = seen.get(s) ?? 0; seen.set(s, n + 1); out.add(n ? `${s}-${n}` : s)
  }
  for (const m of text.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) out.add(m[1])
  anchorCache.set(path, out); return out
}
function links(md) {
  const text = outsideFences(md).replace(/<!--[\s\S]*?-->/g, "").replace(/`[^`\n]*`/g, "")
  return [
    ...[...text.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1]),
    ...[...text.matchAll(/^\s*\[[^\]]+\]:\s*<?(\S+?)>?(?:\s|$)/gm)].map((m) => m[1]),
  ].filter((t) => !/^([a-z][a-z0-9+.-]*:|\/)/i.test(t))
}
const problems = []
const mdFiles = tracked.filter((f) => f.endsWith(".md") && !f.startsWith("vendor/"))
const scope = process.env.SCOPE ? new RegExp(process.env.SCOPE) : /./
for (const file of mdFiles.filter((f) => scope.test(f))) {
  const md = readFileSync(posix.join(root, file), "utf8")
  for (const target of links(md)) {
    const [pathPart, anchor] = target.split("#")
    let p = pathPart.replace(/\?.*$/, "")
    try { p = decodeURIComponent(p) } catch {}
    const resolved = p ? posix.normalize(posix.join(posix.dirname(file), p)) : file
    if (p && !inTree(resolved)) { problems.push(`${file}: link ${target} does not resolve`); continue }
    if (anchor && resolved.endsWith(".md") && !/^L\d+/.test(anchor) && files.has(resolved) && !anchors(resolved).has(anchor.toLowerCase()))
      problems.push(`${file}: link ${target} names no heading in ${resolved}`)
  }
  if (file.startsWith("internal-docs/")) {
    for (const m of outsideFences(md).matchAll(/`([^`\n]+)`/g)) {
      let t = m[1].trim()
      if (!/^(packages|internal-docs|scripts|iac|\.github|\.claude|targets|patches|vendor\/oxide)\//.test(t)) continue
      if (/[*<>{}$\s|]|\.\.\./.test(t)) continue
      t = t.replace(/[#:].*$/, "").replace(/[.,;)]+$/, "").replace(/\/$/, "")
      if (!inTree(t)) problems.push(`${file}: \`${m[1]}\` names no tracked path`)
    }
  }
}
// Every internal-docs path any tracked text names.
for (const file of tracked) {
  if (file === ".gitignore" || file.startsWith("vendor/") || /\.(png|jpg|jpeg|gif|webp|ico|woff2?|ttf|lock|zip|gz|wasm|pdf)$/i.test(file) || file === "pnpm-lock.yaml") continue
  let text; try { if (statSync(posix.join(root, file)).size > 2e6) continue; text = readFileSync(posix.join(root, file), "utf8") } catch { continue }
  for (const m of text.matchAll(/(?<![\w./-])internal-docs\/[A-Za-z0-9_.\/-]*[A-Za-z0-9_-]/g)) {
    const p = m[0].replace(/\/$/, "")
    if (!inTree(p)) problems.push(`${file}: names ${p}, which is not tracked`)
  }
}
console.log(problems.join("\n")); console.error(problems.length + " problems")
