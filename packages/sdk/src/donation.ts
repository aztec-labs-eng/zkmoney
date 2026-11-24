// `@obsidion/sdk/donation`: what a reader of donation links needs, and nothing that pulls an Aztec
// client or the wallet's contract artifacts.

export { donationTotal } from "./oxide/withdrawal/donationTotal.js"
export type { DonationLink } from "./services/paylink/link/donationPayload.js"
export {
  DonationLookupError,
  type DonationLookupFailure,
  lookUpDonation,
} from "./services/paylink/link/donationLookup.js"
export {
  decodeLinkFragment,
  encodeLinkFragment,
  LINK_SEED_BYTES,
  LinkKind,
} from "./services/paylink/link/linkFragment.js"
