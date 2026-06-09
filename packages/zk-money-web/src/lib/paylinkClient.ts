export type FetchConnectResult =
  | { kind: "ok"; encryptedData: string }
  | { kind: "not_found" }
  | { kind: "error"; reason: string }

/**
 * Fetch a connect blob's ciphertext by handle from paylinkStorage
 * (`GET /paylink/connect/:handle` — the same endpoint the app's
 * PaylinkStorageClient.fetchConnect uses; reimplemented here because this SPA
 * is a standalone zero-`@obsidion`-dep package). The read is non-destructive:
 * single-use is enforced device-side via the deletion key, so a 404 means
 * redeemed-or-expired, not an error. Never caches — the blob may be deleted
 * between visits and a stale 200 would mask that.
 */
export async function fetchConnectBlob(opts: {
  paylinkUrl: string
  handle: string
}): Promise<FetchConnectResult> {
  const { paylinkUrl, handle } = opts

  let res: Response
  try {
    res = await fetch(
      `${paylinkUrl.replace(/\/$/, "")}/paylink/connect/${encodeURIComponent(handle)}`,
      { cache: "no-store" },
    )
  } catch {
    return { kind: "error", reason: "network" }
  }

  if (res.status === 404) return { kind: "not_found" }
  if (!res.ok) return { kind: "error", reason: `http_${res.status}` }

  let body: unknown
  try {
    body = await res.json()
  } catch {
    return { kind: "error", reason: "malformed" }
  }

  const encryptedData = (body as { encryptedData?: unknown })?.encryptedData
  if (typeof encryptedData !== "string" || encryptedData.length === 0) {
    return { kind: "error", reason: "malformed" }
  }

  return { kind: "ok", encryptedData }
}
