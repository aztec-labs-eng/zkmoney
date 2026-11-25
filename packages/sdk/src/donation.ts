// `@obsidion/sdk/donation`: a donation link's query and total, with no Aztec client or contract artifacts.

export {
  donationSource,
  donationTally,
  donationTotal,
  SETTLED_BLOCKS,
  type DonationSource,
  type DonationTally,
} from "./oxide/withdrawal/donationTotal.js"
export {
  donationFromQuery,
  donationQuery,
  type DonationLink,
} from "./services/donation/donationLink.js"
