/**
 * The account's ways to get paid outside zk.money, read from its pay-details link record: the bytes
 * its link key signed, under the seed a request link carries.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { WalletError } from "@obsidion/core/errors"
import {
  findLinkPayloads,
  latestLinkRecord,
  LinkKind,
  type LinkLocatorClasses,
} from "@obsidion/sdk"
import { decodePayDetails, type PayDetails } from "../core/payDetails/payDetailsCodec"

export interface FoundPayDetails extends PayDetails {
  version: number
}

/** The newest complete version of the record under `seed`, or null while none is published. */
export async function readPayDetails(
  node: Pick<AztecNode, "getPrivateLogsByTags">,
  locator: LinkLocatorClasses,
  seed: Uint8Array,
): Promise<FoundPayDetails | null> {
  const record = latestLinkRecord(await findLinkPayloads(node, locator, LinkKind.PayDetails, seed))
  if (!record) return null
  try {
    return { version: record.version, ...decodePayDetails(record.bytes) }
  } catch (e) {
    throw new WalletError("unknown", `pay details v${record.version} unreadable: ${String(e)}`)
  }
}
