import type { ClaimReview } from "./types"

/** Audit trail for every load-bearing public claim on the site. "verified" claims
 * trace to implementation-backed sources at the time of writing; anything a human
 * must confirm before a launch-mode flip or copy change is "needs-human-review". */
export const CLAIMS: ClaimReview[] = [
  {
    claim: "zk.money is a non-custodial private-payments app on Aztec; no backend holds user signing keys; operated services can delay or refuse service but cannot move or redirect funds.",
    status: "verified",
    source: "DESIGN.md §2.6 (trust table + cryptographic invariant)",
  },
  {
    claim: "Accounts are created with passkeys (WebAuthn, Face ID), no seed phrase; the master key derives from the passkey and is backed up via the passkey provider (iCloud Keychain and other supported managers).",
    status: "verified",
    source: "DESIGN.md §2.1.1; docs/account/secret-key.md; OnboardingV3 copy ('Backed up automatically via iCloud. Nothing to write down or remember.')",
  },
  {
    claim: "A full Aztec PXE runs on-device with native ZK proving; keys and private state never leave the device.",
    status: "verified",
    source: "DESIGN.md §3.4.1; root CLAUDE.md mobile architecture",
  },
  {
    claim: "Tags (alice.zk.money) are public usernames registered onchain via a one-way name hash; transaction-level privacy (amounts, counterparties) is the guarantee — not handle unlinkability.",
    status: "verified",
    source: "DESIGN.md §2.5, §2.6; app tutorial copy ('Your @tag is public, but not your money')",
  },
  {
    claim: "“Only you and the sender can see a transaction. Not the blockchain. Not us.” — quoted shipped product copy.",
    status: "verified",
    source: "OnboardingV3TutorialContentView.swift (shipped onboarding)",
  },
  {
    claim: "Payment links escrow funds on Aztec; the claim secret rides the URL #fragment and is never sent to servers; links expire on a 7–60 day schedule and unclaimed funds are reclaimable after expiry; optional email protection is verified with a zkJWT of a Google/Apple sign-in.",
    status: "verified",
    source: "DESIGN.md §2.3; docs/paylink/paylinks.md; paylink-web README (fragment-only)",
  },
  {
    claim: "Claiming a payment link happens in the zk.money app (the paylink.zk.money browser page carries no claim UI today). The site deliberately avoids 'no app needed'.",
    status: "verified",
    source: "packages/paylink-web/README.md; DESIGN.md §2.3",
  },
  {
    claim: "Each deposit from Ethereum uses a fresh single-use address that can't be linked to the recipient's @tag; sweeping is automated; the recipient claims with no gas; a small flat fee is shown before sending; L1 observers still see amount/timing.",
    status: "verified",
    source: "DESIGN.md §2.4, §3.4.4; vendor/oxide sipa.md; app copy ('This is a one-time unique address…')",
  },
  {
    claim: "Withdrawals to any Ethereum address are live; finalization is permissionless (anyone can finalize a published withdrawal).",
    status: "verified",
    source: "DESIGN.md §2.4.2",
  },
  {
    claim: "Oxide is an independent verification layer: AWS Nitro attested enclaves independently re-check operations (value conservation, double-spend rules) and co-sign; compromising funds requires breaking both the ZK circuits and the enclave layer. Attributed to oxide, not zk.money.",
    status: "verified",
    source: "vendor/oxide/engineering-design-docs/oxide.md (deployment-aligned pin)",
  },
  {
    claim: "Sends are free in the app today (network fees sponsored via the fee-payment contract, subject to per-device rate limits).",
    status: "verified",
    source: "DESIGN.md §2.2.2; app UI copy ('Fees: Free'); docs/fees/fpc.md",
  },
  {
    claim: "In-flight payments can be cancelled before they land.",
    status: "verified",
    source: "docs/account/cancel-retry.md (user-facing cancel is live)",
  },
  {
    claim: "Launch state: private beta on Aztec testnet; mainnet cutover in progress but no shipped build enables it.",
    status: "verified",
    source: "DESIGN.md §5.7; src/config.ts (testnet default); onboarding ('YOU'RE ONE OF THE FIRST USERS!')",
  },
  {
    claim: "invite/live mode primary-CTA destinations (App Store / TestFlight / waitlist URL) — no real distribution links exist in the repo (store URL is a placeholder, waitlist URL is a TODO). Both modes currently point at the X account and MUST be updated before flipping modes.",
    status: "needs-human-review",
    source: "src/config.ts WAITLIST_URL TODO + apps.apple.com placeholder",
  },
  {
    claim: "The 'Guess Who's Back?' campaign motif — no such campaign exists anywhere in the repo. The showCampaignMotif flag exists but is false in every mode; enabling it requires real campaign material.",
    status: "needs-human-review",
    source: "repo-wide search: zero matches",
  },
  {
    claim: "Supported asset wording — each environment runs exactly one stablecoin (test token on testnet; BOLD planned for mainnet). The site says 'one supported stablecoin at launch' and names no symbol.",
    status: "needs-human-review",
    source: "DESIGN.md §3.2.1; docs/mainnet-migration-checklist.md",
    note: "Confirm public token naming at mainnet cutover.",
  },
  {
    claim: "Deposit fee magnitude — the site says 'a small flat fee is shown before you send' and deliberately omits the ~$0.25 figure, which may change.",
    status: "needs-human-review",
    source: "DESIGN.md deposit-fee display (~$0.25 at 18dp)",
  },
]
