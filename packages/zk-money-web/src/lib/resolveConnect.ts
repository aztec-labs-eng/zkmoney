// Orchestration for a /connect | /request link: fetch the ciphertext by
// handle, decrypt with the fragment key, validate fail-closed, classify.
//
// Failure mapping (plan D1): a NAMED link degrades to the gateway on any
// packet problem — the subdomain still identifies who to pay, so a fresh
// gateway address for {name} beats an error page. A NAME-LESS link has no
// fallback identity: 404 -> "used" (redeemed-or-expired is the expected
// single-use lifecycle, not a fault), anything else -> fail-closed error.

import { fetchConnectBlob as defaultFetchConnectBlob } from "./paylinkClient"
import { decryptConnectBlob as defaultDecryptConnectBlob } from "./connectCrypto"
import { parseConnectPayload, classifyConnectPayload } from "./connectPacket"

// The fetch-layer `reason` (network / http_5xx / malformed) is deliberately
// NOT threaded into the `error` arm: every name-less failure renders the same
// retriable error view, and a named link never surfaces an error at all.
export type ConnectResolution =
  | { kind: "embedded"; stealthAddress: `0x${string}`; amount?: string }
  | { kind: "gateway" } // named links only — never produced when hasName is false
  | { kind: "download" }
  | { kind: "used" }
  | { kind: "error" }

export interface ResolveConnectDeps {
  fetchConnectBlob: typeof defaultFetchConnectBlob
  decryptConnectBlob: typeof defaultDecryptConnectBlob
}

export async function resolveConnect(
  opts: {
    paylinkUrl: string
    handle: string
    key: string
    hasName: boolean
    isRequest: boolean
    network: string
  },
  deps: ResolveConnectDeps = {
    fetchConnectBlob: defaultFetchConnectBlob,
    decryptConnectBlob: defaultDecryptConnectBlob,
  },
): Promise<ConnectResolution> {
  const { paylinkUrl, handle, key, hasName, isRequest, network } = opts

  const fetched = await deps.fetchConnectBlob({ paylinkUrl, handle })
  if (fetched.kind === "not_found") return hasName ? { kind: "gateway" } : { kind: "used" }
  if (fetched.kind === "error") return hasName ? { kind: "gateway" } : { kind: "error" }

  let json: unknown
  try {
    const plaintext = deps.decryptConnectBlob(fetched.encryptedData, key)
    json = JSON.parse(new TextDecoder().decode(plaintext))
  } catch {
    // Integrity failure (tampered/forged/wrong key) or non-JSON plaintext.
    return hasName ? { kind: "gateway" } : { kind: "error" }
  }

  const parsed = parseConnectPayload(json)
  if (!parsed.ok) return hasName ? { kind: "gateway" } : { kind: "error" }

  return classifyConnectPayload(parsed.payload, { hasName, isRequest, network })
}
