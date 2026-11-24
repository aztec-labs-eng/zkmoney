// Resolving a donation link through a contract service, or the bundled locator class.

import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { type DonationLink, firstDonation } from "./donationPayload.js"
import { LinkKind } from "./linkFragment.js"
import { bundledLinkLocator } from "./linkLocator.js"
import { findLinkPayloads, type LinkLocatorClasses } from "./linkPayloads.js"

export * from "./donationPayload.js"

/**
 * The donation a short link's seed stands for: the first payload its key signed that decodes.
 * Undefined until the announce tx lands. A reader with no contract service reads the bundled class.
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
    deps.contractService ?? bundledLinkLocator,
    LinkKind.Donation,
    seed,
  )
  return firstDonation(found.map(({ bytes }) => bytes))
}
