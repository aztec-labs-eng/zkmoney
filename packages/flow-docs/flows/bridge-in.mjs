const web = "packages/web-wallet/test/features/deposit"
const core = "packages/front-core/test"
const flow = "packages/wallet-features/src/flows/deposit/bridgeInFlow.ts"
const tracker = "packages/front-core/src/engine/deposits/bridgeInTracker.ts"
const statusCopy = "packages/wallet-features/src/deposit/BridgeInStatus/BridgeInStatus.copy.ts"

export default {
  key: "bridge-in",
  group: "Funds in",
  order: 2,
  title: "Deposit from another chain",
  summary:
    "The user pays from a wallet on Base, Arbitrum or another chain. Across delivers the funds to a one-time address on Ethereum. From there it is an ordinary deposit.",
  starts: "a signed-in user picks a coin on another chain in Deposit and connects a wallet.",
  done: "Across fills the one-time address, and the deposit reaches the private balance.",
  docs: ["packages/docs/content/deposit.md", "internal-docs/architecture/runtime-flows.md"],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["sender", "Sender's wallet", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["across", "Across", "teal"],
    ["sipa", "Deposit address (SIPA)", "orange"],
    ["l2", "Aztec", "purple"],
  ],
  steps: [
    {
      from: "sender",
      to: "wallet",
      label: "connect and pass screening",
      say: "The user connects a wallet. The sheet screens its address on the chain it pays from.",
      code: ["packages/web-wallet/src/ui/parts/screening.tsx#useScreenedAddress"],
    },
    {
      from: "wallet",
      to: "across",
      label: "ask for a quote",
      dash: true,
      screen: "amount",
      say: "The user types an amount. Across prices the bridge, and the sheet shows what arrives.",
      code: ["packages/front-core/src/core/services/crossChain/acrossBridgeIn.ts#AcrossBridgeIn"],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review the deposit",
      screen: "review",
      say: "The review shows the amounts and the fees. The user accepts Across's terms once, then presses Deposit.",
      code: ["packages/wallet-features/src/flows/useAcrossTerms.ts#ACROSS_TERMS"],
    },
    {
      from: "wallet",
      to: "across",
      label: "quote to a one-time address",
      dash: true,
      say: "The wallet takes a fresh one-time address and asks for a new quote that pays it.",
      code: [`${flow}#openBridgeInFlow`],
    },
    {
      from: "sender",
      to: "sender",
      label: "approve the token",
      screen: "approving",
      say: "If the coin needs an approval, the user signs it first. The wallet waits until it lands.",
      code: [`${flow}#openBridgeInFlow`],
    },
    {
      from: "sender",
      to: "across",
      label: "send the bridge call",
      say: "The user signs the call that hands the funds to Across. The wallet saves a record before it asks.",
      code: [`${flow}#openBridgeInFlow`],
    },
    {
      from: "wallet",
      to: "across",
      label: "read the status",
      dash: true,
      screen: "bridging",
      say: "The wallet asks Across every 10 seconds, and every minute while the page is hidden.",
      code: [`${tracker}#bridgeInTracker`],
    },
    {
      from: "across",
      to: "sipa",
      label: "fill on Ethereum",
      screen: "filled",
      say: "Across pays the one-time address on Ethereum.",
    },
    {
      from: "sipa",
      to: "l2",
      label: "sweep and claim",
      screen: "arrived",
      say: "The ordinary deposit takes over. A relayer sweeps the address, and the wallet claims the funds.",
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    amount: { path: "/dev/mock/deposit/bridge-in" },
    review: { path: "/dev/mock/deposit/bridge-review" },
    approving: { path: "/dev/mock/deposit/bridging-approving" },
    bridging: { path: "/dev/mock/deposit/bridging" },
    filled: { path: "/dev/mock/deposit/bridged" },
    arrived: { path: "/dev/mock/deposit/bridge-arrived" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "screened",
      at: 1,
      when: "Screening refuses the wallet, or does not answer",
      then: "Review stays off and nothing is signed. The user can connect a different wallet.",
      tests: ["uncleared"],
      code: ["packages/web-wallet/src/ui/parts/screening.tsx#useScreenedAddress"],
    },
    {
      id: "below_fee",
      at: 2,
      when: "The amount is too small to cover the bridge fee",
      then: "The sheet names the fee and keeps Review off.",
      tests: ["belowFee"],
      code: ["packages/wallet-features/src/flows/deposit/bridgeChains.ts#bridgeRefusedFee"],
    },
    {
      id: "switched",
      at: 3,
      when: "The user switches account during the review",
      then: "The sheet goes back to the amount. Nothing is sent.",
      tests: ["switched"],
    },
    {
      id: "repriced",
      at: 4,
      when: "The new quote is worse by more than 1%",
      then: "The sheet returns to the review and shows the new amounts. Nothing is sent.",
      tests: ["repriced"],
      code: [`${flow}#REPRICE_PERCENT`],
    },
    {
      id: "over_cap",
      at: 4,
      when: "The new quote lands over the deposit cap",
      then: "The sheet returns to the review. The wallet is not asked to sign.",
      tests: ["overCap"],
    },
    {
      id: "approval_reverted",
      at: 5,
      when: "The approval reverts",
      then: "The flow stops before the bridge call. The funds stay in the sender's wallet.",
      tests: ["approvalReverted"],
    },
    {
      id: "rejected",
      at: 6,
      when: "The user rejects the bridge call",
      then: "The wallet ends the saved record. The funds stay in the sender's wallet.",
      tests: ["rejected"],
    },
    {
      id: "reloaded",
      at: 6,
      when: "The page reloads while the user signs",
      then: "The wallet finds the call on the origin chain by its nonce, then follows it.",
      tests: ["reloaded"],
      code: [`${tracker}#readSigning`],
    },
    {
      id: "reverted",
      at: 7,
      when: "The bridge call reverts on the origin chain",
      then: "The sheet says the deposit didn't go through. The amount stayed in the sender's wallet.",
      tests: ["reverted"],
      code: [`${tracker}#readBridgeIn`],
    },
    {
      id: "sped_up",
      at: 7,
      when: "The user speeds up the call in their own wallet",
      then: "The wallet follows the replacement transaction to its fill.",
      tests: ["spedUp"],
      code: [`${tracker}#readBridgeIn`],
    },
    {
      id: "expired",
      at: 8,
      when: "Across does not fill in time",
      then: "The sheet says the amount is being returned. Across refunds the wallet on the origin chain.",
      tests: ["refunded"],
      code: [statusCopy],
    },
    {
      id: "new_device",
      at: 8,
      when: "The account opens on a new device after the fill",
      then: "The wallet rebuilds the record from the fill on Ethereum. Fills in native ether are not rebuilt.",
      tests: ["rebuilt"],
      code: ["packages/front-core/src/engine/deposits/bridgeInRebuild.ts#readFunding"],
    },
  ],

  headless: {
    interface: "close",
    calls: ["packages/wallet-features/src/flows/deposit/bridgeInFlow.ts#openBridgeInFlow"],
    inUi: [
      "The flow trusts its caller to say that screening cleared the wallet.",
      "Only the sheet asks the user to accept Across's terms.",
    ],
    verdict: "skip",
    why: "The sandbox has no Across. The test would fake the bridge, which is the step most likely to fail. Unit tests cover the wallet's part.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    uncleared: {
      file: `${web}/bridgeInFlow.test.ts`,
      title: "asks no wallet and saves nothing until the depositor clears screening",
      proves: "A wallet that screening has not cleared cannot send.",
    },
    belowFee: {
      file: `${core}/services/crossChain/bridgeIn.test.ts`,
      title:
        "names an amount under the fees by Across's code, and any other failure a failed quote",
      proves: "The wallet tells an amount that is too small from a quote that failed.",
    },
    switched: {
      file: `${web}/bridgeInFlow.test.ts`,
      title: "sends a review back to the amount when the wallet switches account",
      proves: "A review never outlives the account it was priced for.",
    },
    happy: {
      file: `${web}/bridgeInFlow.test.ts`,
      title: "signs the approvals first, then the bridge call, saved with its hash and followed",
      proves: "The order of the signatures, and the saved record the tracker follows.",
    },
    repriced: {
      file: `${web}/bridgeInFlow.test.ts`,
      title:
        "goes back to the review, sending nothing, when the bridge price drops, and sends the new one next",
      proves: "The user confirms a worse price before anything is signed.",
    },
    overCap: {
      file: `${web}/bridgeInFlow.test.ts`,
      title: "goes back to the review, asking no wallet, when the fresh quote lands past the cap",
      proves: "A deposit over the cap stops before the first signature.",
    },
    approvalReverted: {
      file: `${web}/bridgeInFlow.test.ts`,
      title: "stops at a reverted approval, before the bridge call, and saves nothing",
      proves: "No bridge call follows a failed approval.",
    },
    rejected: {
      file: `${web}/bridgeInSendAnswer.test.ts`,
      title: "ends the signing record when the wallet refuses while the chain shows nothing",
      proves: "A rejected call leaves no pending deposit.",
    },
    reloaded: {
      file: `${core}/engine/deposits/bridgeInTracker.test.ts`,
      title: "settles a call signed before a reload by its nonce, then reads it like any other",
      proves: "A reload during the signature does not lose the deposit.",
    },
    reverted: {
      file: `${core}/engine/deposits/bridgeInTracker.test.ts`,
      title:
        "fails a bridge-in whose origin call reverted, and keeps it pending when the receipt read fails",
      proves: "Only a revert the chain reports fails the deposit.",
    },
    spedUp: {
      file: `${core}/engine/deposits/bridgeInTracker.test.ts`,
      title:
        "follows a sped-up resend to its hash, and fills it from the provider's word on that hash",
      proves: "A replacement transaction keeps the same deposit.",
    },
    refunded: {
      file: `${core}/engine/deposits/bridgeInTracker.test.ts`,
      title: "reads an expired record until the provider reports its refund",
      proves: "The wallet follows an expired bridge until the refund.",
    },
    rebuilt: {
      file: `${core}/engine/deposits/bridgeInRebuild.test.ts`,
      title: "rebuilds the bridge-in from the fill alone, before the bridge has recorded it",
      proves: "A new device finds the deposit from Ethereum.",
    },
  },
}
