// Pure planning for the front-end publish (scripts/publish-frontend.ts): where the bundle lands in
// the wallet's bucket, each file's headers and the order it goes up in, so an index.html that
// reaches a viewer never names an asset that is not there yet.
import { extname } from "node:path"
import { CAMPAIGN_BASE_PATH, siteUrl } from "../../lib/sitePath"

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
}

/** S3 does not guess types, and CloudFront compresses only the ones it recognizes: wasm must be
 * `application/wasm`, JavaScript a text type. */
export function contentType(key: string): string {
  return CONTENT_TYPES[extname(key).toLowerCase()] ?? "application/octet-stream"
}

/** Hashed assets are immutable, as are the eligibility leaf hashes (named by their root, so a
 * rotation is a new name). index.html names the current hashes, so it is never cached. The rest of
 * the root (og.png, push-sw.js) revalidates on every request. */
export function cacheControl(key: string): string {
  if (key.startsWith("assets/") || key.startsWith("eligibility/")) {
    return "public, max-age=31536000, immutable"
  }
  if (key === "index.html") return "no-cache, no-store, must-revalidate"
  return "no-cache, must-revalidate"
}

/** The bucket prefix the bundle lands under, always inside the wallet's own location: the campaign
 * subtree of the canonical wallet (`launch/`), or of a wallet preview (`previews/wallet-pr-<n>/`,
 * in the staging bucket for staging previews and the prod-preview bucket for prod-backed ones).
 * The handle is the preview host's left-most label, so anything else would let CI write or report
 * an arbitrary location. */
export function publishKeyPrefix(handle: string | undefined, env: string, prodBacked = false): string {
  const subtree = `${CAMPAIGN_BASE_PATH.slice(1)}/`
  if (!handle) {
    if (prodBacked) throw new Error("--prod-backed needs a preview handle")
    return subtree
  }
  if (prodBacked && env !== "prod") {
    throw new Error("prod-backed previews are prod bundles: publish them as prod")
  }
  if (!prodBacked && env !== "staging") throw new Error("front-end previews are staging-only")
  if (!/^wallet-pr-\d+$/.test(handle)) {
    throw new Error(`preview handle '${handle}' must match wallet-pr-<number>`)
  }
  return `previews/${handle}/${subtree}`
}

/**
 * A bundle built without the environment's VITE_ variables carries the local dev origin in
 * index.html and signs the wrong SIWE domain; refuse it before it can reach a viewer. The expected
 * origin is the VITE_SITE_ORIGIN the publish runs with, the same variable the build exported.
 */
export function assertBuiltFor(
  indexHtml: string,
  siteOrigin: string | undefined,
  env: string,
): void {
  if (!siteOrigin) return
  if (!indexHtml.includes(`content="${siteUrl(siteOrigin)}/"`)) {
    throw new Error(
      `index.html was not built for ${env} (og:url is not ${siteUrl(siteOrigin)}); build with the ` +
        `environment's variables exported: pnpm build:frontend ${env}`,
    )
  }
}

export interface PublishPlan {
  /** Upload phases, each fully complete before the next starts. */
  phases: string[][]
  /** CloudFront paths to invalidate once everything is up. */
  invalidations: string[]
}

/**
 * Hashed assets first, then the rest of the root, then index.html alone. Nothing is ever deleted:
 * older hashes keep serving viewers on a cached index and make restoring a previous index.html a
 * safe rollback. Invalidation covers only what can be stale, the unhashed root, at the paths the
 * wallet's distribution serves the campaign on.
 */
export function planPublish(keys: string[]): PublishPlan {
  const index = keys.filter((key) => key === "index.html")
  if (index.length !== 1) throw new Error("the bundle has no index.html")
  const assets = keys.filter((key) => key.startsWith("assets/")).sort()
  const root = keys.filter((key) => !key.startsWith("assets/") && key !== "index.html").sort()
  return {
    phases: [assets, root, index],
    invalidations: [
      CAMPAIGN_BASE_PATH,
      `${CAMPAIGN_BASE_PATH}/`,
      `${CAMPAIGN_BASE_PATH}/index.html`,
      ...root.map((key) => `${CAMPAIGN_BASE_PATH}/${key}`),
    ],
  }
}
