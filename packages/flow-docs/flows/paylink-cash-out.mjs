const visitor = "packages/web-wallet/e2e/paylink-swap/visitor-claim.spec.ts"
const holder = "packages/web-wallet/e2e/paylink-swap/claim.spec.ts"
const web = "packages/web-wallet/test/features/paylink"
const ui = "packages/web-wallet/src/ui/paylink"
const features = "packages/wallet-features/src"
const flows = `${features}/flows/paylink`
const sdk = "packages/sdk/src/services/paylink"

export default {
  key: "paylink-cash-out",
  group: "Payments",
  order: 5,
  title: "Cash a paylink out to Ethereum",
  summary:
    "Whoever holds a paylink can send its funds to an Ethereum address, as DAI or swapped to another token. A visitor needs no account and no passkey.",
  starts: "a visitor or an account holder opens a paylink.",
  done: "the withdrawal record reads `done` and the Ethereum address holds the funds.",
  docs: [
    "internal-docs/paylink/paylinks.md",
    "internal-docs/paylink/paylink-contracts.md",
    "internal-docs/bridge/withdrawals.md",
  ],

  // Colors: blue is the wallet, gray is an outside party, teal is an off-chain service, orange is
  // Ethereum, purple is Aztec.
  actors: [
    ["wallet", "Link page", "blue"],
    ["enclave", "Oxide enclave", "teal"],
    ["escrow", "Paylink escrow", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["portal", "Portal and executor", "orange"],
    ["address", "Ethereum address", "gray"],
  ],
  steps: [
    {
      from: "wallet",
      to: "escrow",
      label: "read the link",
      dash: true,
      say: "The link holds the keys that read the escrow. The page shows the amount and the note.",
      code: [`${flows}/sponsoredPaylink.ts#viewLink`],
    },
    {
      from: "wallet",
      to: "escrow",
      label: "check the voucher",
      dash: true,
      say: "A voucher from the creator pays for a visitor's cash-out. The page checks that it is unspent.",
      code: [
        `${flows}/paylinkExit.ts#linkVoucherUses`,
        `${features}/paylink/visitorChoice.ts#visitorChoice`,
      ],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "enter an address and a token",
      say: "The visitor taps Claim to an Ethereum wallet and pastes an address. The wallet screens it.",
      code: [`${ui}/ClaimToL1Modal.tsx#ClaimToL1Modal`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review the payout",
      say: "The review shows the network fee and what arrives. A swap also shows a quote.",
    },
    {
      from: "wallet",
      to: "enclave",
      label: "ask for a co-signature",
      say: "The Oxide enclave co-signs the withdrawal. A visitor signs with the link's own keys.",
      code: [`${flows}/paylinkExit.ts#cashOutLink`],
    },
    {
      from: "wallet",
      to: "escrow",
      label: "burn the whole escrow",
      say: "One transaction burns the funds on Aztec and publishes the release request.",
      code: [`${sdk}/claim/paylinkVoucher.ts#exitPaylinkWithVoucher`],
    },
    {
      from: "relayer",
      to: "escrow",
      label: "read the release request",
      dash: true,
      say: "The relayer finds the request on Aztec and waits until Ethereum can verify the burn.",
    },
    {
      from: "relayer",
      to: "portal",
      label: "release the funds",
      say: "The relayer finalizes the withdrawal on Ethereum. A tip from the payout pays it.",
    },
    {
      from: "portal",
      to: "portal",
      label: "swap if asked",
      say: "For ETH, USDC or USDT, an executor contract swaps the DAI before it pays out.",
      code: [`${flows}/paylinkExit.ts#planCashOutSwap`],
    },
    {
      from: "portal",
      to: "address",
      label: "pay the address",
      say: "The tokens reach the address. This payment is public on Ethereum.",
    },
    {
      from: "wallet",
      to: "portal",
      label: "follow the release",
      dash: true,
      say: "The page shows You withdrew and the status until the withdrawal is done.",
      code: [`${ui}/PaylinkVisitorScreen/PaylinkVisitorScreen.tsx#PaylinkVisitorScreen`],
    },
  ],
  // The capture fixtures do not cover the link page's reads, so no screen is captured.
  screens: {},

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "account_holder",
      at: 1,
      when: "An account holder opens the link",
      then: "Home offers Claim to an Ethereum wallet instead. The account's allowance pays, not the voucher.",
      tests: ["holderEth"],
      code: [`${flows}/sponsoredPaylink.ts#claimLinkToL1`],
    },
    {
      id: "no_voucher",
      at: 2,
      when: "The link has no unspent voucher",
      then: "The page asks the visitor to log in or sign up. The funds stay in the link.",
      tests: ["noVoucher"],
    },
    {
      id: "voucher_unread",
      at: 2,
      when: "The voucher check fails",
      then: "The page shows Try again and starts nothing. The funds stay in the link.",
      tests: ["voucherUnread"],
    },
    {
      id: "too_early",
      at: 2,
      when: "The link is not claimable yet",
      then: "The option shows a countdown and stays disabled. The funds stay in the link.",
      tests: ["tooEarly", "protocolEarly"],
      code: [`${features}/paylink/claimWindow.ts#claimWaitSeconds`],
    },
    {
      id: "blocked_address",
      at: 3,
      when: "The address fails the screening",
      then: "The wallet says the address can't receive withdrawals. Nothing is burned.",
      tests: ["blocked"],
      code: [`${flows}/paylinkExit.ts#cashOutLink`],
    },
    {
      id: "over_limit",
      at: 3,
      when: "The link holds more than the withdrawal limit",
      then: "Claim is disabled. The funds can still go to a zk.money account.",
      tests: ["overLimit"],
      code: [`${features}/limits/withdrawalLimit.ts#assertWithinWithdrawalLimit`],
    },
    {
      id: "too_small",
      at: 4,
      when: "The fee would take the whole link",
      then: "The review says the link holds too little, and Confirm and claim is disabled.",
      tests: ["tooSmall"],
    },
    {
      id: "worse_quote",
      at: 4,
      when: "The quote to another chain gets worse at confirm",
      then: "Nothing is burned. The review shows the new quote.",
      tests: ["worseQuote"],
    },
    {
      id: "spent_first",
      at: 6,
      when: "Someone claims or cancels the link first",
      then: "The burn fails and moves nothing. The link then reads as no longer available.",
      tests: ["secondClaim"],
    },
    {
      id: "tab_closed",
      at: 7,
      when: "The visitor closes the page after the burn",
      then: "The relayer still pays the address, because the request is on Aztec.",
      tests: ["voucherExit"],
    },
    {
      id: "no_relayer",
      at: 8,
      when: "No relayer releases a DAI payout",
      then: "The page later offers Finalize it yourself. The funds wait in the portal.",
      tests: ["selfFinalize"],
      code: [
        "packages/front-core/src/core/services/bridge/withdrawalPhases.ts#canSelfFinalizeWithdrawal",
      ],
    },
    {
      id: "swap_fails",
      at: 9,
      when: "The swap cannot give the promised amount",
      then: "The page offers Recover. The destination address can take the DAI back.",
      tests: ["recover"],
      code: ["packages/front-core/src/engine/feed/feedRules.ts#swapExitReasonFor"],
    },
    {
      id: "reopened",
      at: 11,
      when: "The visitor opens the link again in this browser",
      then: "The page shows You withdrew and the address, not a claimed link.",
      tests: ["visitorDai"],
      code: [`${features}/paylink/linkWithdrawal.ts#selectLinkWithdrawal`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/paylink/sponsoredPaylink.ts#viewLink",
      "packages/wallet-features/src/flows/paylink/paylinkExit.ts#cashOutLink",
    ],
    inUi: [
      "The sheet quotes a bridge again and goes back to review when it is worse.",
      "Only the sheet asks the user to accept Across's terms.",
    ],
    closest: {
      file: "packages/sdk/test/fpc/claimFpcPaylinkExit.sandbox.test.ts",
      title:
        "gifts the link a voucher on create, which a wallet holding only the link spends on an exit to Ethereum",
      misses: "Screening, the saved withdrawal, the relayer and a swap.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already cashes a link out as DAI and as ETH, with the real relayer. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if a rename breaks the match.
  tests: {
    selfFinalize: {
      file: "packages/front-core/test/engine/withdrawals/withdrawalTracker.test.ts",
      title:
        "offers the manual finalize only to a delayed finalizing_l1 burn nothing has been sent for",
      proves:
        "The user can finalize only a withdrawal that is ready and late, a link's cash-out included.",
    },
    visitorDai: {
      file: visitor,
      title: "visitor with no account withdraws a direct paylink as DAI through the relayer",
      proves:
        "A visitor reads the note, cashes out, and the address gets the amount less the fees. A reload shows You withdrew.",
    },
    holderEth: {
      file: holder,
      title: "account holder withdraws a direct paylink as ETH through the relayer",
      proves:
        "An account holder picks ETH, the address gets the quoted ETH, and the link reads Claimed.",
    },
    voucherExit: {
      file: "packages/sdk/test/fpc/claimFpcPaylinkExit.sandbox.test.ts",
      title:
        "gifts the link a voucher on create, which a wallet holding only the link spends on an exit to Ethereum",
      proves:
        "The link alone pays for one exit. The published request then releases it with no wallet and no link.",
    },
    secondClaim: {
      file: "packages/sdk/test/paylink/direct/l1-claim.sandbox.test.ts",
      title: "rejects a second claim of any kind after the L1 claim",
      proves: "After a claim to Ethereum, a claim to Ethereum and a claim to an account both fail.",
    },
    protocolEarly: {
      file: "packages/sdk/test/paylink/direct/l1-claim.sandbox.test.ts",
      title: "rejects a claim before the window opens and leaves the in-window refund open",
      proves: "The contract refuses an early claim, and the creator can still cancel.",
    },
    recover: {
      file: "packages/app-e2e/src/e2e_multi_step_recovery.light.test.ts",
      title:
        "recovers a withdrawal instead of running its route, to the recipient the recovery account signs for",
      proves:
        "The recovery account signs, the recipient it names gets the DAI, and the route never runs. No swap fails in this test.",
    },
    blocked: {
      file: `${web}/visitor/paylinkCashOut.test.ts`,
      title: "refuses a blocked recipient before anything is burned or written",
      proves: "A blocked address leaves no burn and no record.",
    },
    noVoucher: {
      file: `${web}/visitor/paylinkVisitorScreen.test.tsx`,
      title: "a spent voucher opens the ordinary signup even with a ticket on offer",
      proves: "The page opens on the sign-up when the voucher is spent.",
    },
    voucherUnread: {
      file: `${web}/visitor/paylinkVisitorScreen.test.tsx`,
      title: "keeps a failed eligibility check out of signup and offers retry",
      proves: "A failed check disables the cash-out and Try again reads it once more.",
    },
    tooEarly: {
      file: `${web}/visitor/paylinkVisitorScreen.test.tsx`,
      title: "withholds the Ethereum claim until its window is known to be open",
      proves: "The option counts down, then enables.",
    },
    overLimit: {
      file: `${web}/claim/claimToL1Modal.test.tsx`,
      title: "refuses a link one atomic unit over before review or burn",
      proves: "A link just over the limit shows the reason and cannot reach the review.",
    },
    tooSmall: {
      file: `${web}/claim/claimToL1Modal.test.tsx`,
      title: "refuses a link the fee would consume",
      proves: "The review shows the reason and disables Confirm and claim.",
    },
    worseQuote: {
      file: `${web}/claim/claimRoute.test.ts`,
      title: "burns nothing when the confirm's quote lands worse, and the review shows that quote",
      proves: "A worse quote at confirm sends nothing and replaces the one on screen.",
    },
  },
}
