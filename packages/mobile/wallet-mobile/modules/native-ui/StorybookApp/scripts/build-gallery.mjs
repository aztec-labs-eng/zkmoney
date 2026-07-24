#!/usr/bin/env node
// Builds a browsable markdown gallery from `xcrun xcresulttool export attachments` output.
//
//   node build-gallery.mjs --attachments <exported-dir> --out <gallery-dir>
//
// The exported dir contains the attachment files plus a manifest.json mapping exported file
// names to the human-readable attachment names set by ScreenshotCatalogueTests. The manifest
// shape has shifted across Xcode releases, so any JSON object carrying both
// `exportedFileName` and `suggestedHumanReadableName` is treated as an attachment entry; if
// no manifest parses, the PNGs are used as-is. Output: <out>/shots/*.png + <out>/index.md
// (relative <img> refs, so GitHub's blob view renders the gallery for a private repo).

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs"
import { basename, extname, join } from "node:path"

function arg(name) {
  const i = process.argv.indexOf(`--${name}`)
  if (i === -1 || i + 1 >= process.argv.length) {
    console.error(`Missing required argument --${name}`)
    process.exit(1)
  }
  return process.argv[i + 1]
}

const attachmentsDir = arg("attachments")
const outDir = arg("out")

// xcresulttool suggests "<attachment name>_<idx>_<UUID>.<ext>" — strip its suffix and any
// extension so the attachment name set by the test is what names and captions the shot.
const cleanName = (s) =>
  s
    .replace(/_\d+_[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}/g, "")
    .replace(/\.(png|jpe?g|heic|txt)$/i, "")

function collectManifestEntries(node, found) {
  if (Array.isArray(node)) {
    for (const item of node) collectManifestEntries(item, found)
  } else if (node && typeof node === "object") {
    if (
      typeof node.exportedFileName === "string" &&
      typeof node.suggestedHumanReadableName === "string"
    ) {
      found.push({ file: node.exportedFileName, name: cleanName(node.suggestedHumanReadableName) })
    }
    for (const value of Object.values(node)) collectManifestEntries(value, found)
  }
}

let entries = []
const manifestPath = join(attachmentsDir, "manifest.json")
if (existsSync(manifestPath)) {
  try {
    collectManifestEntries(JSON.parse(readFileSync(manifestPath, "utf8")), entries)
  } catch (err) {
    console.warn(`manifest.json unparseable (${err.message}); falling back to raw files`)
  }
}
if (entries.length === 0) {
  entries = readdirSync(attachmentsDir)
    .filter((f) => f !== "manifest.json")
    .map((f) => ({ file: f, name: basename(f, extname(f)) }))
}

const sanitize = (s) =>
  s
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")

mkdirSync(join(outDir, "shots"), { recursive: true })

const shots = []
let summaryText = null
const seen = new Set()
for (const entry of entries) {
  const src = join(attachmentsDir, entry.file)
  if (!existsSync(src)) continue
  const ext = extname(entry.file).toLowerCase()
  if (ext === ".txt") {
    if (entry.name.includes("capture-summary")) summaryText = readFileSync(src, "utf8")
    continue
  }
  if (![".png", ".jpg", ".jpeg", ".heic"].includes(ext)) continue
  let target = `${sanitize(entry.name)}${ext === ".png" ? ".png" : ext}`
  while (seen.has(target)) target = `x-${target}`
  seen.add(target)
  copyFileSync(src, join(outDir, "shots", target))
  shots.push({ file: target, caption: entry.name.replace(/^\d+\s*/, "") })
}
shots.sort((a, b) => a.file.localeCompare(b.file, "en", { numeric: true }))

const sha = process.env.GITHUB_SHA ?? ""
const ref = process.env.SCREENSHOT_REF ?? process.env.GITHUB_REF_NAME ?? ""
const runURL =
  process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
    : ""

const COLS = 3
const rows = []
for (let i = 0; i < shots.length; i += COLS) {
  const cells = shots
    .slice(i, i + COLS)
    .map((s) => `<img src="shots/${s.file}" width="230"><br><sub>${s.caption}</sub>`)
  while (cells.length < COLS) cells.push("")
  rows.push(`| ${cells.join(" | ")} |`)
}

const lines = [
  "# Mobile UI screenshots",
  "",
  `Key-screen previews rendered from \`NativeUIKit\` via the StorybookApp catalogue.`,
  "",
  ...(ref ? [`- Branch: \`${ref}\``] : []),
  ...(sha ? [`- Commit: \`${sha.slice(0, 12)}\``] : []),
  ...(runURL ? [`- Workflow run: ${runURL}`] : []),
  `- Screenshots: ${shots.length}`,
  "",
  `| ${Array(COLS).fill(" ").join(" | ")} |`,
  `| ${Array(COLS).fill("---").join(" | ")} |`,
  ...rows,
  "",
]
if (summaryText) {
  lines.push("## Capture summary", "", "```", summaryText.trim(), "```", "")
}

writeFileSync(join(outDir, "index.md"), lines.join("\n"))
console.log(`Gallery: ${shots.length} screenshots -> ${join(outDir, "index.md")}`)
if (shots.length === 0) {
  console.error("No screenshots found in attachments dir")
  process.exit(1)
}
