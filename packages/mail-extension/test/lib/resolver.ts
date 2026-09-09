/** Public-key lookup for DKIM: a static map for fixtures, real DNS for exported mail. */

import { createPublicKey, type KeyObject } from "node:crypto"
import { resolveTxt } from "node:dns/promises"

/**
 * `missing` and `revoked` are held apart from `error` because a rotated-away selector is not a
 * defect in the message, and the measurement has to be able to say so.
 */
export type KeyStatus = "found" | "missing" | "revoked" | "malformed" | "error"

export type KeyResult = {
  status: KeyStatus
  key?: KeyObject
  detail?: string
}

export type Resolver = (selector: string, domain: string) => Promise<KeyResult>

export function recordName(selector: string, domain: string): string {
  return `${selector}._domainkey.${domain}`
}

/** Turns a DKIM TXT record into a key. An empty `p=` means the key was revoked, not absent. */
export function parseDkimRecord(txt: string): KeyResult {
  const tags = new Map<string, string>()
  for (const part of txt.split(";")) {
    const eq = part.indexOf("=")
    if (eq === -1) continue
    tags.set(part.slice(0, eq).trim(), part.slice(eq + 1).trim())
  }
  const p = tags.get("p")
  if (p === undefined) return { status: "malformed", detail: "no p= tag" }
  if (p === "") return { status: "revoked" }
  const keyType = tags.get("k") ?? "rsa"
  if (keyType !== "rsa") return { status: "malformed", detail: `unsupported k=${keyType}` }
  try {
    const key = createPublicKey({
      key: Buffer.from(p.replace(/\s+/g, ""), "base64"),
      format: "der",
      type: "spki",
    })
    return { status: "found", key }
  } catch (err) {
    return { status: "malformed", detail: err instanceof Error ? err.message : String(err) }
  }
}

/** Resolver over a `name -> TXT` map, so fixtures verify with no network. */
export function staticResolver(records: Record<string, string>): Resolver {
  return async (selector, domain) => {
    const txt = records[recordName(selector, domain)]
    if (txt === undefined) return { status: "missing" }
    return parseDkimRecord(txt)
  }
}

export function dnsResolver(): Resolver {
  return async (selector, domain) => {
    try {
      const chunks = await resolveTxt(recordName(selector, domain))
      if (chunks.length === 0) return { status: "missing" }
      // A TXT record longer than 255 octets arrives as several strings that must be concatenated.
      const records = chunks.map((parts) => parts.join(""))
      const dkim = records.find((r) => /(^|;)\s*p=/.test(r)) ?? records[0]
      return parseDkimRecord(dkim)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === "ENOTFOUND" || code === "ENODATA" || code === "NXDOMAIN")
        return { status: "missing" }
      return { status: "error", detail: code ?? (err instanceof Error ? err.message : String(err)) }
    }
  }
}

/** Never resolves anything; every selector reads as missing. */
export function offlineResolver(): Resolver {
  return async () => ({ status: "missing", detail: "offline" })
}

export function cached(inner: Resolver): Resolver {
  const seen = new Map<string, Promise<KeyResult>>()
  return (selector, domain) => {
    const name = recordName(selector, domain)
    const hit = seen.get(name)
    if (hit) return hit
    const pending = inner(selector, domain)
    seen.set(name, pending)
    return pending
  }
}
