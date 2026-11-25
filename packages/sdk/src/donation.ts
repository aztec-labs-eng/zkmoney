// `@obsidion/sdk/donation`: a donation link's query and total, with no Aztec client or contract artifacts.

export {
  donationSource,
  donationTally,
  SETTLED_BLOCKS,
  type DonationTally,
} from "./oxide/withdrawal/donationTotal.js"
export {
  donationFromQuery,
  donationQuery,
  type DonationLink,
} from "./services/donation/donationLink.js"
