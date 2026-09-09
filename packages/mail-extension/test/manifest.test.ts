/**
 * The manifest against what the code it ships actually reaches for.
 *
 * An extension page's cross-origin fetch is refused unless `host_permissions` names the host, and
 * the refusal reads as "Failed to fetch" with nothing pointing at the manifest. The browser proving
 * suite cannot catch it either: that harness serves `dist/` from a plain http origin, where
 * ordinary CORS applies and no host permission is involved.
 */

import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))

const manifest = (): { host_permissions: string[] } =>
  JSON.parse(readFileSync(resolve(HERE, "../public/manifest.json"), "utf8")) as {
    host_permissions: string[]
  }

/** Every host bb.js's browser CRS downloader names, read off the installed package. */
function crsHosts(): string[] {
  const source = readFileSync(
    resolve(HERE, "../node_modules/@aztec/bb.js/dest/browser/crs/net_crs.js"),
    "utf8",
  )
  return [...new Set([...source.matchAll(/https:\/\/([a-z0-9.-]+)/g)].map((m) => m[1]))]
}

describe("the manifest", () => {
  it("permits every host the CRS is downloaded from", () => {
    const permitted = manifest().host_permissions
    const found = crsHosts()
    // A CDN that moved and left no trace here is the whole failure mode, so an empty read fails.
    expect(found.length).toBeGreaterThan(0)
    for (const host of found) {
      expect(permitted).toContain(`https://${host}/*`)
    }
  })
})
