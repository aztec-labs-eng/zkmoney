import { decodeBase64, encodeBase64 } from "./bytes"
import { parseTagList } from "./tags"

/**
 * Selector key lookup over DNS-over-HTTPS. The resolver is trusted for key material unless the AD
 * flag says the answer was DNSSEC-validated, so that flag is carried through to the result.
 */

export const GOOGLE_DOH = "https://dns.google/resolve"
export const CLOUDFLARE_DOH = "https://cloudflare-dns.com/dns-query"

const NAME =
  /^[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?(\.[A-Za-z0-9_]([A-Za-z0-9_-]*[A-Za-z0-9_])?)*$/

export interface DohOptions {
  readonly endpoint?: string
  readonly fetchImpl?: typeof fetch
  readonly timeoutMs?: number
}

export interface DkimKeyRecord {
  readonly keyType: "rsa" | "ed25519"
  /** SPKI DER for rsa, raw 32 bytes for ed25519. */
  readonly publicKey: Uint8Array
  /** h= on the key record: hash algorithms this key may be used with. */
  readonly hashAlgorithms: readonly string[] | null
  /** s= on the key record: service types. */
  readonly serviceTypes: readonly string[] | null
  readonly testingMode: boolean
}

export type KeyRecordLookup =
  | {
      readonly status: "found"
      readonly records: readonly DkimKeyRecord[]
      readonly dnssecValidated: boolean
    }
  /** NXDOMAIN, no TXT, or a revoked (empty p=) key. The selector has rotated away. */
  | { readonly status: "no-record"; readonly reason: string }
  /** A record exists but cannot be used as a key. Not the same as the selector being gone. */
  | { readonly status: "malformed"; readonly reason: string }
  /** Transport or resolver failure. Never reported as a missing selector. */
  | { readonly status: "dns-error"; readonly reason: string }

interface DohAnswer {
  readonly name?: string
  readonly type?: number
  readonly data?: string
}

interface DohResponse {
  readonly Status?: number
  readonly AD?: boolean
  readonly Answer?: readonly DohAnswer[]
}

export async function lookupKeyRecord(
  selector: string,
  domain: string,
  options: DohOptions = {},
): Promise<KeyRecordLookup> {
  if (!NAME.test(selector)) return { status: "malformed", reason: `invalid selector "${selector}"` }
  if (!NAME.test(domain)) return { status: "malformed", reason: `invalid domain "${domain}"` }

  const name = `${selector}._domainkey.${domain}`
  const endpoint = options.endpoint ?? GOOGLE_DOH
  const doFetch = options.fetchImpl ?? fetch
  const url = `${endpoint}?name=${encodeURIComponent(name)}&type=TXT`

  let payload: DohResponse
  try {
    const response = await doFetch(url, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 5000),
    })
    if (!response.ok)
      return { status: "dns-error", reason: `resolver returned HTTP ${response.status}` }
    payload = (await response.json()) as DohResponse
  } catch (error) {
    return { status: "dns-error", reason: `resolver unreachable: ${String(error)}` }
  }

  // An absent Status or record type is tolerated: a resolver that omits either costs the caller the
  // NXDOMAIN/empty distinction (both land on no-record) and hands `parseKeyRecord` a string it
  // validates anyway. A present one is honoured exactly.
  const rcode = payload.Status ?? 0
  if (rcode === 3) return { status: "no-record", reason: `${name} does not exist (NXDOMAIN)` }
  if (rcode !== 0) return { status: "dns-error", reason: `resolver returned RCODE ${rcode}` }

  const texts = (payload.Answer ?? [])
    .filter((answer) => (answer.type ?? 16) === 16 && typeof answer.data === "string")
    .map((answer) => unquoteTxt(answer.data!))
  if (texts.length === 0) return { status: "no-record", reason: `${name} has no TXT record` }

  const records: DkimKeyRecord[] = []
  const problems: string[] = []
  for (const text of texts) {
    const parsed = parseKeyRecord(text)
    if ("record" in parsed) records.push(parsed.record)
    else problems.push(parsed.reason)
  }

  if (records.length > 0) {
    return { status: "found", records, dnssecValidated: payload.AD === true }
  }
  // A revoked key is a published decision to stop vouching, which reads as the selector being gone.
  if (problems.every((problem) => problem === REVOKED)) {
    return { status: "no-record", reason: `${name} publishes a revoked key` }
  }
  return { status: "malformed", reason: `${name}: ${problems.join("; ")}` }
}

const REVOKED = "key revoked (empty p=)"

type KeyRecordParse = { record: DkimKeyRecord } | { reason: string }

export function parseKeyRecord(text: string): KeyRecordParse {
  const parsed = parseTagList(text)
  if (!parsed.ok) return { reason: parsed.reason }

  const version = parsed.tags.get("v")
  if (version !== undefined && version.toUpperCase() !== "DKIM1") {
    return { reason: `unknown key version "${version}"` }
  }

  const keyTypeTag = (parsed.tags.get("k") ?? "rsa").toLowerCase()
  if (keyTypeTag !== "rsa" && keyTypeTag !== "ed25519") {
    return { reason: `unsupported key type "${keyTypeTag}"` }
  }

  const p = parsed.tags.get("p")
  if (p === undefined) return { reason: "key record has no p= tag" }
  if (p.replace(/[ \t\r\n]/g, "") === "") return { reason: REVOKED }
  const publicKey = decodeBase64(p)
  if (publicKey === null) return { reason: "p= is not valid base64" }

  const flags = splitList(parsed.tags.get("t"))
  return {
    record: {
      keyType: keyTypeTag,
      publicKey,
      hashAlgorithms: splitList(parsed.tags.get("h")),
      serviceTypes: splitList(parsed.tags.get("s")),
      testingMode: flags?.includes("y") ?? false,
    },
  }
}

function splitList(value: string | undefined): string[] | null {
  if (value === undefined) return null
  const items = value
    .split(":")
    .map((item) => item.replace(/[ \t\r\n]/g, "").toLowerCase())
    .filter((item) => item !== "")
  return items.length === 0 ? null : items
}

/** DoH returns TXT strings quoted, and splits long records into several quoted chunks. */
function unquoteTxt(data: string): string {
  const chunks = data.match(/"(?:[^"\\]|\\.)*"/g)
  if (chunks === null) return data.trim()
  return chunks.map((chunk) => chunk.slice(1, -1).replace(/\\(.)/g, "$1")).join("")
}

/**
 * The signer's public key as base64 SPKI, for a caller that wants the key material and not a
 * verdict. Null when the selector is gone, which means old mail, not a forgery.
 */
export async function publicKey(
  domain: string,
  selector: string,
  options: DohOptions = {},
): Promise<string | null> {
  const lookup = await lookupKeyRecord(selector, domain, options)
  if (lookup.status !== "found") return null
  const rsa = lookup.records.find((record) => record.keyType === "rsa")
  return rsa ? encodeBase64(rsa.publicKey) : null
}
