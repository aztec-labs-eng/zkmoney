// `@obsidion/sdk/donation`: what a reader of donation links needs, and nothing that pulls the
// wallet's contract artifacts (no @obsidion/contracts root). Resolving a link hashes with bb.js and
// reads the pinned locator artifact, so that half loads only when it is first called.
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import type { DonationLink } from "./services/paylink/link/donationLink.js"
import type { LinkLocatorClasses } from "./services/paylink/link/linkPayloads.js"

export { createNode } from "./node/createNode.js"
export { DONATION_LOG_WINDOW, donationTotal } from "./oxide/withdrawal/donationTotal.js"
export {
  decodeLinkFragment,
  encodeLinkFragment,
  LINK_SEED_BYTES,
  LinkKind,
} from "./services/paylink/link/linkFragment.js"
export type { DonationLink } from "./services/paylink/link/donationLink.js"

/** The donation a short link's seed stands for, read from the node; undefined until it lands. */
export async function resolveShortDonation(
  deps: {
    node: Pick<AztecNode, "getPrivateLogsByTags">
    contractService?: LinkLocatorClasses
  },
  seed: Uint8Array,
): Promise<DonationLink | undefined> {
  const { resolveShortDonation } = await import("./services/paylink/link/donationLink.js")
  return resolveShortDonation(deps, seed)
}
