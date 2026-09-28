// Pure planning for the front-end publish (scripts/publish-frontend.ts): each file's headers and the
// order the bundle goes up in, so an index.html that reaches a viewer never names an asset that is
// not there yet.
import { extname } from "node:path"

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

/** Deterministic per-PR prefix: staging previews (pr-<n>) in the front-end bucket, prod-backed ones
 * (launch-pr-<n>, a prod bundle) under campaign/ in the prod-preview bucket. The handle is the host's
 * left-most label, so anything else would let CI write or report an arbitrary location. */
export function previewKeyPrefix(handle: string | undefined, env: string, prodBacked = false): string {
  if (!handle) {
    if (prodBacked) throw new Error("--prod-backed needs a preview handle")
    return ""
  }
  if (prodBacked) {
    if (env !== "prod") throw new Error("prod-backed previews are prod bundles: publish them as prod")
    if (!/^launch-pr-\d+$/.test(handle)) {
      throw new Error(`preview handle '${handle}' must match launch-pr-<number>`)
    }
    return `campaign/previews/${handle}/`
  }
  if (env !== "staging") throw new Error("front-end previews are staging-only")
  if (!/^pr-\d+$/.test(handle)) throw new Error(`preview handle '${handle}' must match pr-<number>`)
  return `previews/${handle}/`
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
  if (!indexHtml.includes(`content="${siteOrigin.replace(/\/$/, "")}/"`)) {
    throw new Error(
      `index.html was not built for ${env} (og:url is not ${siteOrigin}); build with the ` +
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
 * safe rollback. Invalidation covers only what can be stale, the unhashed root.
 */
export function planPublish(keys: string[]): PublishPlan {
  const index = keys.filter((key) => key === "index.html")
  if (index.length !== 1) throw new Error("the bundle has no index.html")
  const assets = keys.filter((key) => key.startsWith("assets/")).sort()
  const root = keys.filter((key) => !key.startsWith("assets/") && key !== "index.html").sort()
  return {
    phases: [assets, root, index],
    invalidations: ["/", "/index.html", ...root.map((key) => `/${key}`)],
  }
}
