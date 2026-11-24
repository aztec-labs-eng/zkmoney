// Reading a donation link with no Aztec client and no barretenberg: the tag is three Poseidon2
// hashes in plain TypeScript, the log comes from one JSON-RPC call, and the envelope opens with
// noble. For a page that only shows a link, such as the donation card on X.

import { poseidon2Hash } from "@zkpassport/poseidon2"
import { decodeDonationLocatorPayload, type DonationLink } from "./donationPayload.js"
import { openLinkEnvelope } from "./linkEnvelope.js"
import { LinkKind } from "./linkFragment.js"

// linkPayloads' separators ("LKSE" / "LKTG") and the protocol's PRIVATE_LOG_FIRST_FIELD.
const SECRET_SEPARATOR = 0x4c4b5345n
const TAG_SEPARATOR = 0x4c4b5447n
export const PRIVATE_LOG_FIRST_FIELD = 2769976252n

/** The pinned LinkLocator's address: salt 0, the pinned class (test/…/donationLookup.test.ts). */
export const PINNED_LINK_LOCATOR_ADDRESS =
  0x1335463038d508c578312abc978bd4a97ad56ead3c1c4710d9981a7f57d3a1e4n

const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")
const word = (value: bigint) => `0x${value.toString(16).padStart(64, "0")}`

/** The siloed tag a link's announce log carries under the pinned locator. */
export function pinnedLinkLogTag(kind: LinkKind, seed: Uint8Array): bigint {
  const secret = poseidon2Hash([SECRET_SEPARATOR, BigInt(kind), BigInt(`0x${toHex(seed)}`)])
  const tag = poseidon2Hash([TAG_SEPARATOR, secret])
  return poseidon2Hash([PRIVATE_LOG_FIRST_FIELD, PINNED_LINK_LOCATOR_ADDRESS, tag])
}

function wordBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/, "").padStart(64, "0")
  return Uint8Array.from(clean.match(/../g)!, (pair) => parseInt(pair, 16))
}

/**
 * The donation a short link's seed stands for, read from an Aztec node over JSON-RPC: the first
 * payload its key signed that decodes. Undefined until the announce tx lands.
 */
export async function lookUpDonation(
  node: { url: string; apiKey?: string; fetch?: typeof fetch },
  seed: Uint8Array,
): Promise<DonationLink | undefined> {
  const response = await (node.fetch ?? fetch)(node.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(node.apiKey ? { "x-api-key": node.apiKey } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "aztec_getPrivateLogsByTags",
      params: [{ tags: [word(pinnedLinkLogTag(LinkKind.Donation, seed))], includeEffects: false }],
    }),
  })
  if (!response.ok) throw new Error(`the Aztec node answered ${response.status}`)
  const body = (await response.json()) as {
    result?: { logData: string[]; blockNumber: number }[][]
    error?: { message?: string }
  }
  if (!body.result) throw new Error(body.error?.message ?? "the Aztec node sent no result")
  const logs = body.result.flat().sort((a, b) => a.blockNumber - b.blockNumber)
  for (const log of logs) {
    const bytes = openLinkEnvelope(LinkKind.Donation, seed, log.logData.slice(1).map(wordBytes))
    if (!bytes) continue
    try {
      return decodeDonationLocatorPayload(bytes)
    } catch {
      continue
    }
  }
  return undefined
}
