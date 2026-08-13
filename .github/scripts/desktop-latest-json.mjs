#!/usr/bin/env node
/**
 * Builds the `latest.json` manifest the desktop download page reads, from the assets of a
 * published `desktop-v*` GitHub release.
 *
 * Checksums are only ever copied out of the release's SHA256SUMS asset — the file a human
 * verified before publishing — and never recomputed here, so the CDN cannot advertise a digest
 * the release itself does not vouch for.
 *
 * buildManifest is pure (a listing + the SHA256SUMS text in, the manifest out); only the CLI
 * touches the filesystem.
 *
 *   node .github/scripts/desktop-latest-json.mjs --dir release-assets --tag desktop-v0.1.0 \
 *     --published-at 2026-08-13T10:00:00Z --base-url https://dl.zk.money/desktop --out latest.json
 *   node .github/scripts/desktop-latest-json.mjs --self-test
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { parseArgs } from "node:util"
import { pathToFileURL } from "node:url"

export const TAG_PREFIX = "desktop-v"

/** Bare-filename checksum manifest attached to every release by release-web-wallet-desktop.yml. */
export const CHECKSUMS_FILE = "SHA256SUMS"

/**
 * The one installer indexed per platform, keyed by extension. The macOS `.zip` and the
 * `.blockmap` sidecars ship to the CDN but stay out of the manifest — nothing consumes them.
 */
export const PLATFORMS = [
  { key: "mac", kind: "dmg", ext: ".dmg" },
  { key: "windows", kind: "nsis", ext: ".exe" },
  { key: "linux", kind: "AppImage", ext: ".AppImage" },
]

// ── Pure ─────────────────────────────────────────────────────────────────────────────────

/** Parses `<64 hex>  <bare filename>` lines as `sha256sum` writes them. @returns {Map<string,string>} */
export function parseSha256Sums(text) {
  const sums = new Map()
  for (const line of text.split("\n")) {
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/.exec(line.trim())
    if (match) sums.set(match[2], match[1])
  }
  return sums
}

/**
 * @param {object} input
 * @param {{name: string, size: number}[]} input.files asset listing of the release
 * @param {string} input.sha256sums contents of the release's SHA256SUMS asset
 * @param {string} input.tag `desktop-vX.Y.Z`
 * @param {string} input.publishedAt ISO8601 timestamp from the release event
 * @param {string} input.baseUrl public CDN base, e.g. https://dl.zk.money/desktop
 * @returns {{manifest: object, warnings: string[]}}
 */
export function buildManifest({ files, sha256sums, tag, publishedAt, baseUrl }) {
  if (!tag?.startsWith(TAG_PREFIX))
    throw new Error(`tag "${tag}" does not start with ${TAG_PREFIX}`)
  const version = tag.slice(TAG_PREFIX.length)
  if (!version) throw new Error(`tag "${tag}" carries no version after ${TAG_PREFIX}`)
  if (!baseUrl) throw new Error("--base-url is required")
  if (!publishedAt || Number.isNaN(Date.parse(publishedAt)))
    throw new Error(`--published-at "${publishedAt}" is not a parseable timestamp`)

  const base = `${baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(version)}`
  const sums = parseSha256Sums(sha256sums)
  const warnings = []
  const platforms = {}

  for (const { key, kind, ext } of PLATFORMS) {
    // Installer names carry the version, so a per-platform tie only happens on a multi-arch
    // build; pick lexicographically rather than by listing order so the manifest is stable.
    const matches = files
      .filter((f) => f.name.endsWith(ext))
      .sort((a, b) => (a.name < b.name ? -1 : 1))
    if (!matches.length) {
      warnings.push(`no ${ext} asset in the release — omitting "${key}" from latest.json`)
      continue
    }
    if (matches.length > 1)
      warnings.push(`${matches.length} ${ext} assets — indexing ${matches[0].name} for "${key}"`)

    const { name, size } = matches[0]
    // A hard failure: an asset absent from SHA256SUMS has nothing a downloader can verify against.
    const sha256 = sums.get(name)
    if (!sha256) throw new Error(`${name} is missing from ${CHECKSUMS_FILE}`)

    platforms[key] = { kind, url: `${base}/${encodeURIComponent(name)}`, sha256, size }
  }

  return {
    manifest: { version, tag, publishedAt, sha256sums: `${base}/${CHECKSUMS_FILE}`, platforms },
    warnings,
  }
}

export const render = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`

// ── IO ───────────────────────────────────────────────────────────────────────────────────

export const listAssets = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => ({ name: entry.name, size: statSync(join(dir, entry.name)).size }))

// ── CLI ──────────────────────────────────────────────────────────────────────────────────

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values } = parseArgs({
    options: {
      "dir": { type: "string" },
      "tag": { type: "string" },
      "published-at": { type: "string" },
      "base-url": { type: "string" },
      "out": { type: "string" },
      "self-test": { type: "boolean" },
    },
  })

  // Annotate rather than stack-trace: the message is the whole diagnosis.
  try {
    if (values["self-test"]) {
      await selfTest()
    } else {
      const dir = values.dir ?? "."
      const { manifest, warnings } = buildManifest({
        files: listAssets(dir),
        sha256sums: readFileSync(join(dir, CHECKSUMS_FILE), "utf8"),
        tag: values.tag,
        publishedAt: values["published-at"],
        baseUrl: values["base-url"],
      })
      // A partial release is visible in the run without failing it.
      for (const warning of warnings) console.error(`::warning::${warning}`)
      const json = render(manifest)
      if (values.out) writeFileSync(values.out, json)
      process.stdout.write(json)
    }
  } catch (error) {
    console.error(`::error::${error.message}`)
    process.exit(1)
  }
}

/** Exercises the manifest rules without AWS, a release, or a checkout. */
async function selfTest() {
  const { default: assert } = await import("node:assert/strict")

  const sums = [
    "1111111111111111111111111111111111111111111111111111111111111111  zk.money Desktop-0.1.0.dmg",
    "2222222222222222222222222222222222222222222222222222222222222222  zk.money Desktop Setup 0.1.0.exe",
    "3333333333333333333333333333333333333333333333333333333333333333  zk.money Desktop-0.1.0.AppImage",
    "4444444444444444444444444444444444444444444444444444444444444444  zk.money Desktop-0.1.0-mac.zip",
  ].join("\n")
  const files = [
    { name: "zk.money Desktop-0.1.0.dmg", size: 101 },
    { name: "zk.money Desktop-0.1.0.dmg.blockmap", size: 1 },
    { name: "zk.money Desktop Setup 0.1.0.exe", size: 202 },
    { name: "zk.money Desktop-0.1.0.AppImage", size: 303 },
    { name: "zk.money Desktop-0.1.0-mac.zip", size: 404 },
    { name: CHECKSUMS_FILE, size: 9 },
  ]
  const input = {
    files,
    sha256sums: sums,
    tag: "desktop-v0.1.0",
    publishedAt: "2026-08-13T10:00:00Z",
    baseUrl: "https://dl.zk.money/desktop",
  }

  // Happy path: three platforms, the .zip and .blockmap present but unindexed.
  const { manifest, warnings } = buildManifest(input)
  assert.deepEqual(warnings, [])
  assert.equal(manifest.version, "0.1.0")
  assert.equal(manifest.tag, "desktop-v0.1.0")
  assert.equal(manifest.publishedAt, "2026-08-13T10:00:00Z")
  assert.equal(manifest.sha256sums, "https://dl.zk.money/desktop/0.1.0/SHA256SUMS")
  assert.deepEqual(Object.keys(manifest.platforms), ["mac", "windows", "linux"])
  assert.deepEqual(manifest.platforms.linux, {
    kind: "AppImage",
    url: "https://dl.zk.money/desktop/0.1.0/zk.money%20Desktop-0.1.0.AppImage",
    sha256: "3".repeat(64),
    size: 303,
  })

  // Spaces (and only spaces) are encoded in the URL; the digest comes from SHA256SUMS.
  assert.equal(
    manifest.platforms.mac.url,
    "https://dl.zk.money/desktop/0.1.0/zk.money%20Desktop-0.1.0.dmg",
  )
  assert.equal(manifest.platforms.windows.sha256, "2".repeat(64))
  assert.equal(manifest.platforms.mac.kind, "dmg")
  assert.equal(manifest.platforms.windows.kind, "nsis")

  // A trailing slash on the base URL must not double up.
  assert.equal(
    buildManifest({ ...input, baseUrl: "https://dl.zk.money/desktop/" }).manifest.sha256sums,
    "https://dl.zk.money/desktop/0.1.0/SHA256SUMS",
  )

  // Missing platform: omitted + warned, never fatal.
  const partial = buildManifest({
    ...input,
    files: files.filter((f) => !f.name.endsWith(".exe")),
  })
  assert.deepEqual(Object.keys(partial.manifest.platforms), ["mac", "linux"])
  assert.equal(partial.warnings.length, 1)
  assert.match(partial.warnings[0], /\.exe/)

  // An indexed asset with no SHA256SUMS line is fatal.
  assert.throws(
    () => buildManifest({ ...input, sha256sums: sums.split("\n").slice(1).join("\n") }),
    /Desktop-0\.1\.0\.dmg is missing from SHA256SUMS/,
  )

  // Multi-arch: lexicographically first wins, with a warning.
  const multi = buildManifest({
    ...input,
    files: [...files, { name: "zk.money Desktop-0.1.0-arm64.dmg", size: 505 }],
    sha256sums: `${sums}\n${"5".repeat(64)}  zk.money Desktop-0.1.0-arm64.dmg`,
  })
  assert.match(multi.manifest.platforms.mac.url, /arm64/)
  assert.equal(multi.warnings.length, 1)

  // Bad inputs.
  assert.throws(() => buildManifest({ ...input, tag: "v0.1.0" }), /does not start with desktop-v/)
  assert.throws(() => buildManifest({ ...input, tag: "desktop-v" }), /carries no version/)
  assert.throws(() => buildManifest({ ...input, publishedAt: "nope" }), /parseable timestamp/)

  console.log("desktop-latest-json self-test: ok")
}
