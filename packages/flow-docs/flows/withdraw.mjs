const spec = "packages/web-wallet/e2e/bridge/withdraw.spec.ts"
const epoch = "packages/app-e2e/src/e2e_epoch_proofs_relayer.test.ts"
const web = "packages/web-wallet/test/features/withdraw"
const core = "packages/front-core/test/engine"
const flows = "packages/wallet-features/src/flows/withdraw"
const engine = "packages/front-core/src/engine"
const phases = "packages/front-core/src/core/services/bridge/withdrawalPhases.ts"

const fresh = "/withdraw/fresh?flowFixture=success"
const toAmount = [
  {
    action: "fill",
    testId: "withdraw-address",
    value: "0x7777777777777777777777777777777777777777",
  },
  { action: "fill", label: "Name this address", value: "Rainbow" },
  { action: "waitFor", selector: "[data-testid=withdraw-address-continue]:enabled" },
  { action: "click", testId: "withdraw-address-continue" },
  { action: "fill", testId: "withdraw-amount", value: "500" },
  { action: "waitFor", selector: "[data-testid=withdraw-amount-continue]:enabled" },
]
const toReview = [
  ...toAmount,
  { action: "click", testId: "withdraw-amount-continue" },
  { action: "waitFor", testId: "withdraw-confirm" },
]

export default {
  key: "withdraw",
  group: "Funds out",
  order: 1,
  title: "Withdraw to Ethereum",
  summary:
    "The user sends DAI from the private balance to an Ethereum address. The wallet burns it on Aztec. Once a proof reaches Ethereum, a relayer releases the funds to the recipient.",
  starts: "a user with a balance opens Withdraw.",
  done: "the recipient holds the DAI on Ethereum, and Activity shows the withdrawal as Paid.",
  docs: ["packages/docs/content/withdraw.md", "internal-docs/bridge/withdrawals.md"],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["wallet", "zk.money wallet", "blue"],
    ["screen", "Address screening", "teal"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["portal", "Oxide portal", "orange"],
    ["recipient", "Recipient", "gray"],
  ],
  steps: [
    {
      from: "wallet",
      to: "screen",
      label: "check the address",
      screen: "address",
      say: "The user pastes an address or an ENS name. The wallet screens it and shows how private it is.",
      code: ["packages/web-wallet/src/ui/withdraw/WithdrawFlow/WithdrawFlow.tsx"],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "choose the amount and speed",
      screen: "amount",
      say: "The typed amount leaves the balance, fee included. Fast adds a prover tip. Standard adds none.",
      code: [`${flows}/withdrawQuoteView.ts`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review the withdrawal",
      screen: "review",
      say: "The review shows what the recipient gets, the fee and the speed.",
    },
    {
      from: "wallet",
      to: "screen",
      label: "screen again, then sign",
      screen: "passkey",
      say: "The user presses Withdraw privately. The wallet screens the address again, then asks for the passkey.",
      code: [`${flows}/withdrawGateway.ts#assertRecipientAllowed`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "prove on the device",
      say: "The sheet closes once the passkey is done. A notice asks the user to keep the tab open until it's sent.",
      code: [`${flows}/withdrawScreenFlow.ts#openWithdrawFlow`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "burn the DAI",
      say: "A sponsored transaction burns the DAI and broadcasts a release request. The user pays no gas.",
      code: [`${flows}/withdrawGateway.ts#runBurn`],
    },
    {
      from: "l2",
      to: "relayer",
      label: "release request",
      dash: true,
      say: "Any Oxide relayer can pick up the request.",
    },
    {
      from: "l2",
      to: "portal",
      label: "epoch proof reaches Ethereum",
      say: "A proof of the epoch lands on Ethereum. The portal can release the burn only after that.",
    },
    {
      from: "relayer",
      to: "portal",
      label: "finalize the withdrawal",
      say: "The relayer pays the gas and takes its tip from the withdrawal.",
    },
    {
      from: "portal",
      to: "recipient",
      label: "pay the DAI",
      say: "The portal releases the DAI through the MultiStepExecutor, which pays the recipient in the same transaction.",
    },
    {
      from: "wallet",
      to: "portal",
      label: "read the release",
      dash: true,
      screen: "activity",
      say: "The wallet sees that the portal spent the withdrawal, and Activity shows it as Paid.",
      code: [`${engine}/withdrawals/withdrawalTracker.ts#withdrawalStepper`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    address: { path: "/dev/mock/withdraw/address-fresh" },
    amount: { scenario: "activity", path: fresh, steps: toAmount },
    review: { scenario: "activity", path: fresh, steps: toReview },
    passkey: { path: "/dev/mock/withdraw/status-passkey" },
    activity: {
      path: "/activity?flowFixture=off",
      scenario: "activity",
      steps: [
        { action: "click", selector: 'button:has-text("$900")', first: true },
        { action: "waitFor", role: "dialog" },
      ],
    },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "refused",
      at: 1,
      when: "Screening refuses the address",
      then: "The sheet says so in red and keeps Continue off. Nothing leaves the balance.",
      tests: ["blocked"],
      code: [`${flows}/withdrawGateway.ts#assertRecipientAllowed`],
    },
    {
      id: "screen_down",
      at: 1,
      when: "Screening does not answer",
      then: "The sheet says it couldn't verify the address and offers Retry. Continue stays off.",
      tests: ["screenDown"],
      code: ["packages/web-wallet/src/ui/withdraw/WithdrawFlow/WithdrawFlow.tsx#screenFailed"],
    },
    {
      id: "over_limit",
      at: 2,
      when: "The amount, fees included, is over the $5,000 limit",
      then: "The wallet refuses the withdrawal before it screens, records or burns anything.",
      tests: ["overLimit"],
      code: ["packages/wallet-features/src/limits/withdrawalLimit.ts#assertWithinWithdrawalLimit"],
    },
    {
      id: "fee_changed",
      at: 3,
      when: "The fee changes while the review is open",
      then: "The review says the fee changed and shows the new amounts before the user confirms.",
      tests: ["feeChanged"],
      code: [`${flows}/withdrawTransition.ts`],
    },
    {
      id: "dismissed",
      at: 4,
      when: "The user closes the passkey prompt",
      then: "The sheet returns to the review. The funds stay in the balance.",
      tests: ["dismissed"],
    },
    {
      id: "closed_proving",
      at: 5,
      when: "The user closes the tab before the burn is sent",
      then: "On the next visit the withdrawal reads Failed. The amount is still in the balance.",
      tests: ["interrupted"],
      code: [`${engine}/withdrawals/withdrawals.ts#failInterrupted`],
    },
    {
      id: "closed_sent",
      at: 6,
      when: "The user closes the tab just after the burn is sent",
      then: "The wallet saved the burn's hash first, so it follows the burn on the next visit.",
      tests: ["hashSaved"],
      code: [`${flows}/withdrawGateway.ts#runBurn`],
    },
    {
      id: "dropped",
      at: 6,
      when: "The network drops the burn",
      then: "The withdrawal reads Failed. The funds are still in the balance, and the user can try again.",
      tests: ["dropped"],
      code: [`${engine}/withdrawals/withdrawalTracker.ts#withdrawalStepper`],
    },
    {
      id: "reorged",
      at: 6,
      when: "A reorg removes a burn that was mined",
      then: "It reads Failed after five minutes. If the burn lands after all, the withdrawal resumes.",
      tests: ["reorged"],
      code: [`${engine}/runtime/reorgPass.ts#reconcileWithdrawal`],
    },
    {
      id: "new_device",
      at: 7,
      when: "The account opens on a new device",
      then: "The wallet finds its burns on Aztec, rebuilds the missing records and follows them.",
      tests: ["rebuilt"],
    },
    {
      id: "fast",
      at: 8,
      when: "The user chose Fast",
      then: "The prover tip pays a relayer to prove the burn before its epoch ends.",
      tests: ["early"],
    },
    {
      id: "no_relayer",
      at: 9,
      when: "No relayer releases the burn within an hour of its proof",
      then: "Activity lets the user finalize it from an Ethereum wallet. The recipient cannot change.",
      tests: ["selfFinalize"],
      code: [
        `${phases}#canSelfFinalizeWithdrawal`,
        `${flows}/selfFinalize.ts#selfFinalizeWithdrawal`,
      ],
    },
    {
      id: "race",
      at: 9,
      when: "A relayer releases it while the user finalizes",
      then: "The user's transaction fails and moves nothing. The withdrawal still finishes.",
      tests: ["race"],
      code: [`${flows}/selfFinalize.ts#selfFinalizeWithdrawal`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/withdraw/withdrawGateway.ts#submitSponsoredWithdrawal",
      "packages/wallet-features/src/flows/withdraw/withdrawScreenFlow.ts#openWithdrawFlow",
    ],
    inUi: [
      "The screen gathers the quotes and limits that the flow reads.",
      "Only the screen blocks an address that ether.fi rejects.",
    ],
    closest: {
      file: "packages/sdk/test/oxide/withdrawalExecutorSwap.sandbox.test.ts",
      title:
        "releases each burn through its own executor, which pays its own fee to its own beneficiary",
      misses: "Screening, the sponsored fee, the saved withdrawal and the relayer.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already withdraws DAI and checks the recipient's balance on Ethereum. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    blocked: {
      file: "packages/web-wallet/test/features/withdraw/withdrawGateway.test.ts",
      title: "screens a bridge-out recipient on its destination chain, and stops on a block",
      proves: "A blocked address stops the shared withdrawal code before the burn.",
    },
    screenDown: {
      file: "packages/web-wallet/test/features/withdraw/fresh/freshAddressGateway.test.ts",
      row: "the screener throws",
      proves: "With no answer from screening, nothing is burned or saved.",
    },
    happy: {
      file: spec,
      title: "withdraw: a sponsored burn is finalized to the L1 recipient",
      proves:
        "The whole path: address, amount, review, burn, relayer release, the recipient's balance on Ethereum, and Paid in Activity.",
    },
    early: {
      file: epoch,
      title:
        "proves a tipped withdrawal early, and claims only the prover tip that pays for its gas",
      proves: "A large enough prover tip buys a proof of the epoch that is still open.",
    },
    overLimit: {
      file: "packages/web-wallet/test/features/limits/withdrawalLimit.test.ts",
      title: "throws the refusal for the subject over the limit, and nothing within it",
      proves: "The check that runs before every burn refuses an amount over the limit.",
    },
    feeChanged: {
      file: "packages/wallet-features/test/flows/withdraw/withdrawTransition.test.ts",
      title: "flags a fee that moves after the review was entered, until the user goes back",
      proves: "The review marks a fee the user has not seen.",
    },
    dismissed: {
      file: `${web}/withdrawFlow.test.ts`,
      title: "returns to the review with no failure when the passkey prompt is dismissed",
      proves: "A closed passkey prompt is not shown as a fault.",
    },
    interrupted: {
      file: `${core}/withdrawals/withdrawals.test.ts`,
      title: "fails only pre-mine rows with no hash older than the timeout, once",
      proves: "Only a withdrawal that was never sent is ended as interrupted.",
    },
    hashSaved: {
      file: `${web}/withdrawGateway.test.ts`,
      title:
        "saves the burn's hash on the record before the node takes it, so a reload can track it",
      proves: "No burn reaches the network without a saved record.",
    },
    dropped: {
      file: `${core}/withdrawals/withdrawalTracker.test.ts`,
      title: "fails a submitted wallet withdrawal whose receipt says dropped",
      proves: "A dropped burn ends the withdrawal.",
    },
    reorged: {
      file: `${core}/runtime/reorgPass.test.ts`,
      title: "the settle window spans pass instances",
      proves:
        "A mined burn fails only after it reads dropped for the whole window. The later recovery is not tested here.",
    },
    rebuilt: {
      file: `${web}/withdrawGateway.test.ts`,
      title: "rebuilds the records a rescan finds and skips the burns already stored",
      proves: "A device with no record of a burn rebuilds it from Aztec.",
    },
    selfFinalize: {
      file: `${core}/withdrawals/withdrawalTracker.test.ts`,
      title:
        "offers the manual finalize only to a delayed finalizing_l1 burn nothing has been sent for",
      proves: "The manual exit opens after the delay, and only for a proven burn.",
    },
    race: {
      file: `${web}/selfFinalize.test.ts`,
      title: "words a revert as a lost race when the withdrawal has since been released",
      proves: "Losing the race to a relayer reads as already released.",
    },
  },
}
