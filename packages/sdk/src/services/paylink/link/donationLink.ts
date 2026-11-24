// Resolving a donation link through a contract service, or the pinned locator class.

import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { decodeDonationLocatorPayload, type DonationLink } from "./donationPayload.js"
import { LinkKind } from "./linkFragment.js"
import { findLinkPayloads, type LinkLocatorClasses } from "./linkPayloads.js"
import { pinnedLinkLocator } from "./pinnedLinkLocator.js"

export * from "./donationPayload.js"

/**
 * The donation a short link's seed stands for: the first payload its key signed that decodes.
 * Undefined until the announce tx lands. A reader with no contract service reads the pinned class.
 */
export async function resolveShortDonation(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService?: LinkLocatorClasses
  },
  seed: Uint8Array,
): Promise<DonationLink | undefined> {
  const found = await findLinkPayloads(
    deps.node,
    deps.contractService ?? pinnedLinkLocator,
    LinkKind.Donation,
    seed,
  )
  for (const { bytes } of found) {
    try {
      return decodeDonationLocatorPayload(bytes)
    } catch {
      continue
    }
  }
  return undefined
}
