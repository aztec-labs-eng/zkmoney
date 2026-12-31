const qa = "packages/web-wallet/e2e/invest/deposit.qa.ts"
const rowRecovery = "packages/web-wallet/e2e/bridge/rowRecovery.qa.ts"
const rows = "packages/front-core/test/e2e/sipaRowSweeps.e2e.ts"
const rules = "packages/wallet-features/test/flows/deposit/investDeposit.test.ts"
const flows = "packages/wallet-features/src/flows"
const engine = "packages/front-core/src/engine"

const held = "demo=fresh&flowFixture=success&investFixture=held"
const chain = "[data-testid^=deposit-chain-] >> nth=0"

export default {
  key: "invest-in",
  group: "Balances",
  order: 2,
  title: "Add ETH to Investments",
  summary:
    "Investments holds ETH. The user sends ETH to a one-time address on Ethereum, or bridges it from another network. The address wraps it to WETH, and the wallet claims it as a private balance that it shows as ETH.",
  starts: "a user with a name opens Investments and selects Deposit.",
  done: "the deposit is claimed, and Investments shows the ETH less the network fee.",
  docs: [
    "packages/docs/content/investments.md",
    "packages/docs/content/deposit.md",
    "packages/docs/content/limits.md",
  ],

  actors: [
    ["sender", "Sender's wallet", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["sipa", "Deposit address (SIPA)", "orange"],
    ["portal", "WETH portal", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "open a deposit address for ETH",
      screen: "address",
      say: "The sheet asks for ETH and shows a one-time address, the limits and the network fee.",
      code: [`${flows}/deposit/investDeposit.ts#investDepositCoin`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "broadcast the sweep operation",
      say: "It is the same kind of address that Wallet uses. Its sweep names every token the account can take.",
      code: [`${engine}/deposits/sipaSweepTokens.ts#sipaSweepTokens`],
    },
    {
      from: "sender",
      to: "sipa",
      label: "send ETH",
      say: "The sender makes a plain ETH transfer on Ethereum.",
    },
    {
      from: "wallet",
      to: "sipa",
      label: "read what the address holds",
      dash: true,
      say: "The wallet reads the address, and works out what arrives once the fee is off.",
      code: [`${flows}/deposit/investDeposit.ts#selectInvestDepositOutcome`],
    },
    {
      from: "relayer",
      to: "sipa",
      label: "deploy and sweep",
      say: "A relayer deploys the address and sweeps it in one transaction. The deposit pays its tip in ETH.",
    },
    {
      from: "sipa",
      to: "portal",
      label: "wrap to WETH, then deposit",
      screen: "arriving",
      say: "The address wraps the ETH and deposits the WETH in its own portal. The Ether page shows it on its way.",
      code: [`${flows}/invest/investAsset.ts#selectArriving`],
    },
    {
      from: "portal",
      to: "l2",
      label: "L1 to L2 message",
      say: "The portal sends a message that only the recipient can claim.",
    },
    {
      from: "wallet",
      to: "l2",
      label: "claim the WETH",
      screen: "asset",
      say: "The wallet claims the deposit as private WETH. Investments shows it as ETH, with its value in dollars.",
    },
  ],

  screens: {
    address: {
      path: `/?${held}`,
      ready: "[data-testid=portfolio]",
      steps: [
        { action: "click", role: "button", name: "Deposit", exact: true },
        { action: "click", selector: `[data-testid=deposit-network-change], ${chain}` },
        { action: "click", selector: chain },
        { action: "waitFor", selector: "[data-testid=picker-ETH]:not([disabled])" },
        { action: "click", testId: "picker-ETH" },
        { action: "wait", ms: 4000 },
      ],
    },
    arriving: {
      path: "/invest/eth?demo=fresh&flowFixture=success&investFixture=bridging",
      ready: "[data-testid=invest-asset-arriving]",
    },
    asset: { path: `/invest/eth?${held}`, ready: "[data-testid=invest-about]" },
  },

  cases: [
    {
      id: "no_name",
      at: 1,
      when: "The account has not claimed its name yet",
      then: "Deposit opens the Deposit page instead. Bridged ETH lands in Wallet as USDC, not in Investments.",
      tests: ["noName"],
      code: [`${flows}/invest/investActions.ts#selectInvestActions`],
    },
    {
      id: "weth",
      at: 3,
      when: "The sender sends WETH instead of ETH",
      then: "It lands in Investments in the same way, and shows as ETH.",
      tests: ["qa", "sweeps"],
      code: [`${flows}/deposit/investDeposit.ts#selectInvestDepositFunds`],
    },
    {
      id: "wallet_address",
      at: 3,
      when: "The ETH goes to an address the user opened for Wallet",
      then: "The address sweeps each token to its own portal, so the ETH still lands in Investments.",
      tests: ["sweeps"],
      code: [`${engine}/deposits/sipaSweepTokens.ts#sipaSweepTokens`],
    },
    {
      id: "bridge",
      at: 3,
      when: "The user bridges ETH from another network, such as Base",
      then: "Across pays WETH to the deposit address. It shows as ETH in Investments.",
      tests: ["bridgeLands", "bridgeSends"],
      code: [`${flows}/deposit/bridgeChains.ts#bridgeLanding`],
    },
    {
      id: "bridge_waits",
      at: 3,
      when: "The user bridges ETH before the list of investments loads",
      then: "The sheet waits for the list. The wallet does not send the ETH to Wallet by mistake.",
      tests: ["bridgeRead"],
      code: [`${flows}/deposit/bridgeChains.ts#bridgeLandingWaits`],
    },
    {
      id: "bridge_token",
      at: 3,
      when: "The bridged coin is a token contract with the symbol ETH",
      then: "It lands in Wallet as USDC. Only a network's native ETH lands in Investments.",
      tests: ["bridgeToken"],
    },
    {
      id: "no_portal",
      at: 3,
      when: "The sender sends a token that no portal takes",
      then: "It never shows as a balance. The user recovers it to an Ethereum address from Settings.",
      tests: ["noRow"],
    },
    {
      id: "over_max",
      at: 4,
      when: "The deposit is over the 3 ETH limit",
      then: "No sweep credits it. It stays at the address, and Activity offers Recover.",
      tests: ["overMax"],
      code: [`${flows}/deposit/investDeposit.ts#selectInvestDepositOutcome`],
    },
    {
      id: "capacity",
      at: 4,
      when: "The ETH deposit capacity of all users is used up",
      then: "The ETH waits at the address until capacity refills. The dollar limit is a separate one.",
      tests: ["capacity"],
      code: [`${flows}/deposit/investDeposit.ts#selectInvestDepositLimits`],
    },
    {
      id: "withdraw_off",
      at: 6,
      when: "The first ETH is still on its way",
      then: "The Ether page shows the amount that will land. Withdraw stays off until it arrives.",
      tests: ["withdrawOff"],
      code: [`${flows}/invest/investAsset.ts#selectAssetPage`],
    },
    {
      id: "no_price",
      at: 8,
      when: "The wallet cannot read the price of ETH",
      then: "Investments still shows the ETH held, and its value reads Not priced yet.",
      tests: ["qa", "noPrice"],
      code: [`${flows}/invest/investView.ts#lineFigure`],
    },
    {
      id: "dollars",
      at: 8,
      when: "The user looks at the dollar balance after the deposit",
      then: "The total across accounts goes up. The balance that Wallet can spend does not.",
      tests: ["qa", "noDollars"],
    },
    {
      id: "new_device",
      at: 8,
      when: "The user opens the account on a new device",
      then: "The wallet finds the same sweeps on the chain, with the token and fee of each.",
      tests: ["claims"],
    },
  ],

  headless: {
    interface: "ready",
    calls: [
      "packages/wallet-features/src/flows/deposit/investDepositFlow.ts#openInvestDepositFlow",
    ],
    closest: {
      file: "packages/front-core/test/e2e/sipaRowSweeps.e2e.ts",
      title: "claims each row's sweep on its own L2 token, and a fresh device rebuilds both",
      misses:
        "Plain ETH, since the test sends WETH, and the wallet's own flow. CI does not run it.",
    },
    verdict: "skip",
    why: "The Investments withdrawal test starts with this deposit, so repairing that test covers both. No sandbox test can send plain ETH, because a deposit address wraps ETH on mainnet only.",
  },

  tests: {
    overMax: {
      file: "packages/wallet-features/test/flows/deposit/investDeposit.test.ts",
      row: "credits nothing over the maximum",
      proves: "A deposit over the limit promises no credit.",
    },
    capacity: {
      file: "packages/wallet-features/test/flows/deposit/investDeposit.test.ts",
      row: "waits for capacity over what fits now",
      proves: "A deposit over the free capacity waits, and still shows what it will credit.",
    },
    qa: {
      file: qa,
      outdated: true,
      title: "Invest shows ETH's price, and WETH sent to its deposit address shows as ETH",
      proves:
        "Written to check the sheet, the deposit, Activity and the totals, with WETH and no native ETH. It looks for labels and test ids that the current screens no longer have, so it needs an update to pass.",
    },
    noRow: {
      file: rowRecovery,
      title: "a token with no row sent to a deposit address is recovered from Settings",
      proves: "USDS sent to a deposit address goes back to an Ethereum wallet through the real UI.",
    },
    sweeps: {
      file: rows,
      title: "the relayer sweeps both rows' tokens sent to a freshly published address",
      proves:
        "One address takes DAI, sUSDS and WETH, and the relayer sweeps each to its own portal.",
    },
    claims: {
      file: rows,
      title: "claims each row's sweep on its own L2 token, and a fresh device rebuilds both",
      proves:
        "Each token's balance goes up less its own fee, and a new device finds the same sweeps.",
    },
    bridgeLands: {
      file: rules,
      title:
        "lands Base's native ETH in Investments, asked for by the zero address and filled as WETH",
      proves: "ETH from Base is routed to the ETH that Investments holds.",
    },
    bridgeSends: {
      file: "packages/web-wallet/test/features/deposit/bridgeInFlow.test.ts",
      title:
        "sends ether out as the WETH the review quoted it to be filled as, and saves that it lands WETH",
      proves: "The bridge transaction and the saved record both name WETH.",
    },
    bridgeRead: {
      file: rules,
      title: "lands it in Investments once the read answers, and in Wallet when no asset takes ETH",
      proves:
        "The landing follows the list of investments once it loads. The wait itself is a separate unit test.",
    },
    bridgeToken: {
      file: rules,
      title: "never holds a contract token named ETH, which lands as USDC",
      proves: "A token contract named ETH is not taken for native ETH.",
    },
    noName: {
      file: rules,
      title: "lands it in Wallet at once while the account owes or claims its name",
      proves: "Bridged ETH goes to Wallet until the account has its name.",
    },
    withdrawOff: {
      file: "packages/wallet-features/test/flows/invest/investActions.test.ts",
      title: "offers no withdrawal while nothing is held",
      proves: "Withdraw needs a balance.",
    },
    noPrice: {
      file: "packages/front-core/test/engine/balances/investLine.test.ts",
      title:
        "gives units no value while their price is unread or its read failed, and marks the failure",
      proves: "A failed price removes the value, not the units.",
    },
    noDollars: {
      file: "packages/front-core/test/engine/feed/arrivingFunds.test.ts",
      title: "counts a deposit swept on an investing asset's token in no dollar balance",
      proves: "ETH on its way does not count as dollars.",
    },
  },
}
