// Reading a donation link with no Aztec client: the tag is three Poseidon2 hashes in plain
// TypeScript, the log comes from one JSON-RPC call, and the envelope opens with noble. Re-deriving the
// tag outside the Aztec client is a recorded exception: docs/paylink/donation-link-lookup.md.

import { poseidon2Hash } from "@zkpassport/poseidon2"
import { bytesToHex, numberToHex } from "viem"
import { type DonationLink, firstDonation } from "./donationPayload.js"
import { openLinkEnvelope } from "./linkEnvelope.js"
import { LinkKind, SECRET_SEPARATOR, TAG_SEPARATOR } from "./linkFragment.js"

/** The protocol's domain separator for a private log's siloed first field. */
const PRIVATE_LOG_FIRST_FIELD = 2769976252n

/** The pinned LinkLocator's address: salt 0, the pinned class (test/…/donationLookup.test.ts). */
export const PINNED_LINK_LOCATOR_ADDRESS =
  0x1335463038d508c578312abc978bd4a97ad56ead3c1c4710d9981a7f57d3a1e4n

/** A lookup the Aztec node did not answer. The node's own words stay in `cause`. */
export class DonationLookupError extends Error {
  constructor(
    readonly reason: "unreachable" | "refused" | "malformed",
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(`The Aztec node did not answer a donation link lookup (${status ?? reason})`, options)
    this.name = "DonationLookupError"
  }
}

/** The siloed tag a link's announce log carries under the pinned locator. */
export function pinnedLinkLogTag(kind: LinkKind, seed: Uint8Array): bigint {
  const secret = poseidon2Hash([BigInt(SECRET_SEPARATOR), BigInt(kind), BigInt(bytesToHex(seed))])
  const tag = poseidon2Hash([BigInt(TAG_SEPARATOR), secret])
  return poseidon2Hash([PRIVATE_LOG_FIRST_FIELD, PINNED_LINK_LOCATOR_ADDRESS, tag])
}

function wordBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/, "").padStart(64, "0")
  return Uint8Array.from(clean.match(/../g)!, (pair) => parseInt(pair, 16))
}

type LogsAnswer = { result?: { logData: string[]; blockNumber: number }[][]; error?: unknown }

/**
 * The first donation payload a short link's key signed that decodes, read from an Aztec node over
 * JSON-RPC. Undefined until the announce tx lands; throws {@link DonationLookupError} when the node
 * does not answer.
 */
export async function lookUpDonation(
  node: { url: string; apiKey?: string; fetch?: typeof fetch },
  seed: Uint8Array,
): Promise<DonationLink | undefined> {
  let response: Response
  try {
    response = await (node.fetch ?? fetch)(node.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(node.apiKey ? { "x-api-key": node.apiKey } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "aztec_getPrivateLogsByTags",
        params: [
          {
            tags: [numberToHex(pinnedLinkLogTag(LinkKind.Donation, seed), { size: 32 })],
            includeEffects: false,
          },
        ],
      }),
    })
  } catch (cause) {
    throw new DonationLookupError("unreachable", undefined, { cause })
  }
  if (!response.ok) throw new DonationLookupError("refused", response.status)
  let body: LogsAnswer
  try {
    body = (await response.json()) as LogsAnswer
  } catch (cause) {
    throw new DonationLookupError("malformed", undefined, { cause })
  }
  if (body.error !== undefined)
    throw new DonationLookupError("refused", undefined, { cause: body.error })
  if (!Array.isArray(body.result)) throw new DonationLookupError("malformed")
  const logs = body.result.flat().sort((a, b) => a.blockNumber - b.blockNumber)
  return firstDonation(
    logs.flatMap((log) => {
      const bytes = openLinkEnvelope(LinkKind.Donation, seed, log.logData.slice(1).map(wordBytes))
      return bytes ? [bytes] : []
    }),
  )
}
