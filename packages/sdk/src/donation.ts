// `@obsidion/sdk/donation`: a donation link reader with no Aztec client or contract artifacts.

export {
  donationSource,
  donationTally,
  donationTotal,
  SETTLED_BLOCKS,
  type DonationSource,
  type DonationTally,
} from "./oxide/withdrawal/donationTotal.js"
export type { DonationLink } from "./services/paylink/link/donationPayload.js"
export { lookUpDonation } from "./services/paylink/link/donationLookup.js"
export {
  decodeLinkFragment,
  encodeLinkFragment,
  LinkKind,
} from "./services/paylink/link/linkFragment.js"
