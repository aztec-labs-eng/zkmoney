const qa = "packages/web-wallet/e2e/invest/withdraw.qa.ts"
const web = "packages/web-wallet/test/features/withdraw"
const unwrap = "packages/sdk/test/oxide/withdrawal/executorUnwrap.test.ts"
const flows = "packages/wallet-features/src/flows/withdraw"
const engine = "packages/front-core/src"

const path = "/invest/eth?demo=fresh&flowFixture=success&investFixture=held"
const ready = "[data-testid=invest-about]"
const button = (name) => `[role="dialog"] button:has-text("${name}"):not([disabled])`
const fillForm = [
  { action: "click", role: "button", name: "Withdraw", exact: true },
  { action: "waitFor", testId: "invest-withdraw-address" },
  {
    action: "fill",
    testId: "invest-withdraw-address",
    value: "0x7777777777777777777777777777777777777777",
  },
  { action: "fill", label: "Amount of ETH to withdraw", value: "0.25" },
  { action: "waitFor", selector: button("Review") },
]

export default {
  key: "invest-out",
  group: "Balances",
  order: 3,
  title: "Withdraw ETH from Investments",
  summary:
    "The wallet burns private WETH on Aztec. On Ethereum, one transaction releases it, unwraps it and pays ETH to the address the user chose. The fees come out of the amount, in ETH.",
  starts: "a user who holds ETH in Investments opens the Ether page.",
  done: "the withdrawal record reads `done`, and the address holds the ETH less the fees.",
  docs: [
    "packages/docs/content/investments.md",
    "packages/docs/content/fees.md",
    "packages/docs/content/address-screening.md",
  ],

  actors: [
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["portal", "WETH portal", "orange"],
    ["executor", "MultiStepExecutor", "orange"],
    ["recipient", "Recipient", "gray"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "open Withdraw",
      screen: "asset",
      say: "The Ether page shows the ETH held. Withdraw opens a sheet for the address and the amount.",
    },
    {
      from: "wallet",
      to: "wallet",
      label: "check the address, price the exit",
      screen: "form",
      say: "The wallet screens the address. It then simulates the payout to that address to find the network fee.",
      code: [`${flows}/investWithdrawFlow.ts#investWithdrawQuotes`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review and confirm",
      screen: "review",
      say: "The review shows the fee and what the address receives. The user confirms with the passkey.",
      code: [`${flows}/investWithdraw.ts#selectInvestWithdrawLines`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "burn WETH to the executor",
      say: "The wallet checks the fees again, then burns the WETH in a sponsored transaction.",
      code: [`${flows}/investWithdrawFlow.ts#submitInvestWithdrawal`],
    },
    {
      from: "l2",
      to: "relayer",
      label: "proven burn",
      dash: true,
      say: "The burn waits for its proof on Ethereum. Then any relayer can release it.",
    },
    {
      from: "relayer",
      to: "portal",
      label: "release the withdrawal",
      say: "The relayer sends one Ethereum transaction. The network fee in the burn pays for it.",
    },
    {
      from: "portal",
      to: "executor",
      label: "pay out the WETH",
      say: "The WETH goes to the executor, not to the recipient.",
    },
    {
      from: "executor",
      to: "recipient",
      label: "unwrap and send ETH",
      say: "The executor pays the protocol fee, unwraps the rest and sends the ETH, all in the same transaction.",
    },
    {
      from: "wallet",
      to: "portal",
      label: "see the release",
      dash: true,
      say: "The wallet finds the release on Ethereum and marks the withdrawal done.",
      code: [`${engine}/engine/withdrawals/withdrawalTracker.ts`],
    },
  ],

  screens: {
    asset: { path, ready },
    form: { path, ready, steps: fillForm },
    review: {
      path,
      ready,
      steps: [
        ...fillForm,
        { action: "click", selector: button("Review") },
        { action: "waitFor", selector: button("Withdraw ETH") },
      ],
    },
  },

  cases: [
    {
      id: "eth_only",
      at: 1,
      when: "The user wants another coin or another network",
      then: "ETH leaves Investments only as ETH on Ethereum. An ordinary withdrawal offers more routes.",
      tests: ["ethOnly"],
      code: [`${flows}/withdrawSource.ts#withdrawSourceDestination`],
    },
    {
      id: "standard_only",
      at: 2,
      when: "The user wants a faster withdrawal",
      then: "Only Standard is offered. The Withdraw page shows Fast as not available.",
      tests: ["standard"],
    },
    {
      id: "fees_in_eth",
      at: 3,
      when: "The user checks the fees",
      then: "A network fee and a 0.00007 ETH protocol fee come out of the amount. No dollars are spent.",
      tests: ["qa", "burn"],
      code: [`${flows}/investWithdraw.ts#selectInvestWithdrawLines`],
    },
    {
      id: "withdraw_page",
      at: 1,
      when: "The user starts from the Withdraw page",
      then: "The From picker lists ETH from Investments. The same withdrawal runs, with To fixed to ETH.",
      tests: ["fromPicker"],
      code: [`${flows}/withdrawSource.ts#selectInvestSources`],
    },
    {
      id: "typed_to",
      at: 2,
      when: "The user types what the address should receive",
      then: "The Withdraw page adds the fee on top, and burns the sum.",
      tests: ["typedTo"],
      code: [`${flows}/investWithdraw.ts#selectInvestBurn`],
    },
    {
      id: "refuses_eth",
      at: 2,
      when: "The address is a contract that cannot take ETH",
      then: "The wallet cannot price the withdrawal and asks the user to check the address. Nothing is sent.",
      tests: ["refusesEth"],
      code: [`${flows}/investWithdraw.ts#selectInvestWithdrawProblem`],
    },
    {
      id: "over_limit",
      at: 2,
      when: "The amount is over 3 ETH",
      then: "The sheet names the limit of one withdrawal and asks for a lower amount.",
      tests: ["overLimit"],
      code: [`${flows}/investWithdraw.ts#selectInvestWithdrawProblem`],
    },
    {
      id: "fee_covers_all",
      at: 2,
      when: "The fees leave nothing of the amount",
      then: "The sheet names the fee and asks for more than that. Nothing is sent.",
      tests: ["tooSmall"],
    },
    {
      id: "unchecked",
      at: 2,
      when: "The address check does not answer",
      then: "The sheet says it could not check the address, and offers Try again. The user cannot go on.",
      tests: ["recheck"],
      code: [`${flows}/investWithdraw.ts#selectInvestWithdrawLines`],
    },
    {
      id: "fees_rose",
      at: 4,
      when: "The fees rise past what the reviewed quote covers",
      then: "The wallet sends nothing. It returns to the review, says so and shows the new fee.",
      tests: ["feesRose"],
      code: [`${flows}/investWithdrawFlow.ts#openInvestWithdrawFlow`],
    },
    {
      id: "late",
      at: 6,
      when: "No relayer releases it within an hour of its proof",
      then: "Activity offers Finalize manually. The user pays the gas, and the ETH still goes to the address.",
      tests: ["selfFinalize"],
      code: [
        `${engine}/core/services/bridge/withdrawalPhases.ts#canSelfFinalizeWithdrawal`,
        `${flows}/selfFinalize.ts#selfFinalize`,
      ],
    },
    {
      id: "new_device",
      at: 9,
      when: "The user opens the account on a new device",
      then: "The wallet rebuilds the withdrawal from the chain, with its address and its fees.",
      tests: ["qa", "rebuild"],
    },
  ],

  headless: {
    interface: "ready",
    calls: [
      "packages/wallet-features/src/flows/withdraw/investWithdrawFlow.ts#openInvestWithdrawFlow",
      "packages/wallet-features/src/flows/withdraw/investWithdrawFlow.ts#submitInvestWithdrawal",
    ],
    verdict: "repair",
    why: "No working test burns from Investments on a chain, and a burn cannot be undone. The manual test covers the whole path, but it looks for labels that the screens no longer have.",
    next: "Update the manual UI test and run it in CI. It funds the account through a deposit address first, so it covers the deposit too.",
  },

  tests: {
    ethOnly: {
      file: "packages/wallet-features/test/flows/withdraw/withdrawSource.test.ts",
      row: "locks wrapped ether to ETH on Ethereum",
      proves: "ETH from Investments has one destination.",
    },
    fromPicker: {
      file: "packages/wallet-features/test/flows/withdraw/withdrawSource.test.ts",
      row: "held wrapped ether",
      proves: "The From picker offers ETH only when the account holds some.",
    },
    overLimit: {
      file: "packages/wallet-features/test/flows/withdraw/investWithdraw.test.ts",
      row: "more than one withdrawal takes",
      proves: "An amount over the limit names the limit.",
    },
    selfFinalize: {
      file: "packages/front-core/test/engine/withdrawals/withdrawalTracker.test.ts",
      title:
        "offers the manual finalize only to a delayed finalizing_l1 burn nothing has been sent for",
      proves:
        "The user can finalize only a withdrawal that is ready and late, a link's cash-out included.",
    },
    qa: {
      file: qa,
      outdated: true,
      title: "Invest withdraws ETH to an Ethereum address, less the tip and the protocol fee",
      proves:
        "Written to check the sheet, the ETH paid, the fees, Activity and a wiped device. It looks for labels and text that the current screens no longer have, so it needs an update to pass.",
    },
    burn: {
      file: `${web}/investWithdrawFlow.test.ts`,
      title:
        "burns the amount to the executor: the reviewed fees to the relayer and the fee jar, the rest unwrapped to the recipient",
      proves: "The burn carries the fees the user reviewed, and pays the rest to the address.",
    },
    feesRose: {
      file: `${web}/investWithdrawFlow.test.ts`,
      title:
        "prices the withdrawal again and returns to the review, saying so, when the reviewed quote no longer covers the fees",
      proves: "A stale quote sends nothing and prices again.",
    },
    tooSmall: {
      file: `${web}/investWithdrawFlow.test.ts`,
      title: "refuses an amount its fees leave nothing of, naming the fees",
      proves: "An amount equal to the fees is refused. One unit more is accepted.",
    },
    standard: {
      file: `${web}/investAssetSteps.test.tsx`,
      title: "offers Standard alone at the burn's standard ETA, with Fast off as not available",
      proves: "The Withdraw page turns Fast off for ETH.",
    },
    recheck: {
      file: `${web}/investAssetSteps.test.tsx`,
      title: "retries a failed address check from the amount step",
      proves: "The retry runs the check again.",
    },
    typedTo: {
      file: `${web}/useInvestWithdraw.test.ts`,
      title: "burns a typed To with the fee its quote names on top, and quotes that burn",
      proves: "The address receives exactly what the user typed.",
    },
    refusesEth: {
      file: unwrap,
      title:
        "refuses with `move.routeUnread` when the release reverts, as for a recipient that takes no ETH",
      proves: "A payout that would fail gets no price.",
    },
    rebuild: {
      file: "packages/front-core/test/services/bridge/withdrawalRescan.test.ts",
      title: "rebuilds an unwrap as a withdrawal to the address its route pays, with its fee",
      proves: "The rebuilt record names the real recipient, not the executor.",
    },
  },
}
