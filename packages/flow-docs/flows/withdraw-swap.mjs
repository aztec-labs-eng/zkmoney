const app = "packages/app-e2e/src"
const web = "packages/web-wallet/test/features/withdraw"
const core = "packages/front-core/test/engine/withdrawals"
const flows = "packages/wallet-features/src/flows/withdraw"
const engine = "packages/front-core/src/engine/withdrawals"
const sdk = "packages/sdk/src/oxide/withdrawal"
const phases = "packages/front-core/src/core/services/bridge/withdrawalPhases.ts"

export default {
  key: "withdraw-swap",
  group: "Funds out",
  order: 2,
  title: "Withdraw as another coin or to another chain",
  summary:
    "The recipient can get USDC, USDT or ETH on Ethereum, or a stablecoin on another chain. The burn names a route. The MultiStepExecutor contract runs that route in the release transaction.",
  starts: "a user picks another coin or network on the amount step of Withdraw.",
  done: "the recipient holds the chosen coin on the chosen network, and Activity shows the withdrawal as Paid.",
  docs: ["packages/docs/content/withdraw.md", "internal-docs/bridge/withdrawals.md"],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["executor", "MultiStepExecutor", "orange"],
    ["across", "Across", "teal"],
    ["recipient", "Recipient", "gray"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "choose the network and coin",
      screen: "amount",
      say: "This example sends USDC to Base. The same steps pay another coin on Ethereum, without the bridge.",
      code: ["packages/wallet-features/src/withdraw/withdrawAssets.ts"],
    },
    {
      from: "wallet",
      to: "across",
      label: "price the route",
      dash: true,
      say: "The wallet asks Across for its fee and simulates the release. A payout on Ethereum needs no Across quote.",
      code: [`${sdk}/executorBridgeOut.ts#quoteExecutorBridgeOut`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review the withdrawal",
      say: "The review shows what lands and the fee. For another chain, the user also accepts Across's terms.",
    },
    {
      from: "wallet",
      to: "wallet",
      label: "sign and prove",
      say: "The wallet screens the recipient and reads the bridge quote again. The user confirms with the passkey.",
      code: [`${flows}/bridgeOut.ts#submitBridgeOut`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "burn to the executor",
      say: "The burn names the executor, the route with its minimums, and the account that may recover the DAI.",
      code: [
        `${flows}/withdrawGateway.ts#planPayoutLeg`,
        `${flows}/bridgeOut.ts#executorBridgeLeg`,
      ],
    },
    {
      from: "l2",
      to: "relayer",
      label: "release request",
      dash: true,
      say: "A relayer picks up the request and waits for the epoch proof on Ethereum.",
    },
    {
      from: "relayer",
      to: "executor",
      label: "release through the portal",
      say: "The portal hands the DAI to the executor, which runs the whole route in this one transaction.",
    },
    {
      from: "executor",
      to: "executor",
      label: "convert the DAI",
      say: "USDC comes from Sky's PSM and USDT from Curve. A payout on Ethereum reaches the recipient here.",
      code: [`${sdk}/executorPayout.ts#executorPayoutAdapters`],
    },
    {
      from: "executor",
      to: "across",
      label: "deposit to the bridge",
      screen: "bridging",
      say: "For another chain, the executor deposits the coin to Across. Activity shows Bridging.",
      code: [`${sdk}/executorBridgeOut.ts#compileExecutorBridgeOut`],
    },
    {
      from: "across",
      to: "recipient",
      label: "fill on the other chain",
      say: "Across pays the recipient on the chosen network.",
    },
    {
      from: "wallet",
      to: "across",
      label: "read the fill",
      dash: true,
      screen: "done",
      say: "The wallet reads the fill from Across, and Activity shows the withdrawal as Paid.",
      code: [`${engine}/withdrawalTracker.ts#stepBridge`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    amount: { path: "/dev/mock/withdraw/amount-bridge" },
    bridging: { path: "/dev/mock/withdraw/status-bridging" },
    done: { path: "/dev/mock/withdraw/done-bridge" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "not_mainnet",
      at: 1,
      when: "The wallet runs on a test network",
      then: "The sheet does not offer USDC or USDT on Ethereum. The swaps need mainnet DAI.",
      tests: ["mainnetOnly"],
      code: [`${sdk}/executorPayout.ts#stablecoinSwapsOffered`],
    },
    {
      id: "etherfi",
      at: 1,
      when: "The recipient is an ether.fi Cash address",
      then: "The sheet offers only USDC and USDT, on the networks where that address takes them.",
      tests: ["etherfiChains"],
      code: ["packages/wallet-features/src/withdraw/etherfi.ts#etherfiRoutes"],
    },
    {
      id: "etherfi_unknown",
      at: 1,
      when: "The ether.fi check does not finish",
      then: "The ether.fi step asks the user to make sure of the address, and keeps Continue on.",
      tests: ["etherfiUnknown"],
      code: [`${engine}/etherfiCheck.ts#checkEtherfiAddress`],
    },
    {
      id: "etherfi_rejected",
      at: 1,
      when: "ether.fi has no record of the address",
      then: "The ether.fi step says it isn't a Cash address and keeps Continue off.",
      tests: ["etherfiAnswer"],
      code: [`${engine}/etherfiCheck.ts#checkEtherfiAddress`],
    },
    {
      id: "gas",
      at: 1,
      when: "The user adds ETH for network fees on Ethereum",
      then: "The same release pays the coin and the ETH. The sheet offers this only for a plain address.",
      tests: ["gasShare"],
      code: [`${flows}/freshAddressGateway.ts#submitFreshAddressWithdrawal`],
    },
    {
      id: "below_floor",
      at: 2,
      when: "The amount is too small for the bridge's fees",
      then: "The sheet counts it as below the fee and keeps Continue off. Nothing is burned.",
      tests: ["belowFloor"],
      code: [`${flows}/withdrawQuoteView.ts#belowFee`],
    },
    {
      id: "worse_quote",
      at: 4,
      when: "The bridge quote gets worse before the burn",
      then: "Nothing is burned. The sheet returns to the review and shows the changed fee.",
      tests: ["worseQuote"],
      code: [`${flows}/bridgeOutQuote.ts#bridgeOutSendable`],
    },
    {
      id: "refused",
      at: 4,
      when: "Screening refuses the recipient on the other chain",
      then: "The withdrawal stops before the burn. The funds stay in the balance.",
      tests: ["screened"],
      code: [`${flows}/withdrawGateway.ts#assertRecipientAllowed`],
    },
    {
      id: "no_relayer",
      at: 7,
      when: "No relayer releases it within an hour of its proof",
      then: "Activity lets the user send the release, which runs the route, or take the DAI instead.",
      tests: ["exits"],
      code: [`${phases}#canExitExecutorWithdrawal`],
    },
    {
      id: "cannot_swap",
      at: 8,
      when: "A price moves past the withdrawal's minimum",
      then: "The release reverts, so the DAI stays in the portal. The user waits or recovers it as DAI.",
      tests: ["routeReverts", "recover"],
      code: [`${flows}/swapRecovery.ts#executorReleaseRuns`],
    },
    {
      id: "recover",
      at: 8,
      when: "The user takes the DAI instead",
      then: "The passkey signs a recovery. The executor sends the DAI to an address the user names.",
      tests: ["recover", "recoverSigned"],
      code: [`${flows}/swapRecovery.ts#recoverExecutorWithdrawal`],
    },
    {
      id: "no_fill",
      at: 10,
      when: "Across does not fill the deposit",
      then: "Across refunds the user's own account on Ethereum. The withdrawal reads Recovered.",
      tests: ["refunded"],
      code: [`${engine}/withdrawalTracker.ts#stepBridge`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/withdraw/withdrawScreenFlow.ts#sendPlan",
      "packages/wallet-features/src/flows/withdraw/bridgeOut.ts#submitBridgeOut",
      "packages/wallet-features/src/flows/withdraw/swapRecovery.ts#recoverExecutorWithdrawal",
    ],
    inUi: [
      "Only the screen asks the user to accept Across's terms.",
      "Only the recovery sheet screens the address that a recovery pays.",
    ],
    closest: {
      file: "packages/app-e2e/src/e2e_multi_step_withdrawal.light.test.ts",
      title:
        "finalizes a multi-step withdrawal through the relayer, swapping the remainder on Curve",
      misses: "The quote, the saved withdrawal and its tracking.",
    },
    verdict: "add",
    why: "When a swap fails, the funds wait in the withdrawal's executor until the user recovers them. Tests prove that recovery in the contracts and for Savings, but never for a withdrawal that the wallet saved. People meet it rarely, so nobody would notice a break until funds are stuck.",
    next: "Withdraw as ETH, make the swap fail, recover the withdrawal, and expect DAI at the address.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    etherfiAnswer: {
      file: "packages/front-core/test/engine/withdrawals/etherfiCheck.test.ts",
      title: "mainnet %s, Optimism %s: %s",
      proves: "The check rejects an address only when both networks answer no.",
    },
    mainnetOnly: {
      file: "packages/wallet-features/test/withdraw/withdrawAssets.test.ts",
      title: "offers USDC and USDT only where the stablecoin executor pays mainnet DAI on mainnet",
      proves: "A test network offers no swap to USDC or USDT.",
    },
    route: {
      file: `${app}/e2e_multi_step_withdrawal.light.test.ts`,
      title:
        "finalizes a multi-step withdrawal through the relayer, swapping the remainder on Curve",
      proves:
        "The real relayer releases a burn whose route swaps DAI to USDT and pays both recipients.",
    },
    recover: {
      file: `${app}/e2e_multi_step_recovery.light.test.ts`,
      title:
        "recovers a withdrawal instead of running its route, to the recipient the recovery account signs for",
      proves: "The recovery account takes the DAI, and the route never runs.",
    },
    etherfiChains: {
      file: `${web}/etherfi.test.ts`,
      title: "keeps the routes on the chains that take the account's own address",
      proves: "A network that ether.fi does not credit at that address is not offered.",
    },
    etherfiUnknown: {
      file: `${web}/useEtherfiAddressVerdict.test.ts`,
      title: "reads unknown when the factory does not answer",
      proves: "A failed check never reads as a confirmed address.",
    },
    gasShare: {
      file: `${web}/fresh/freshAddressGateway.test.ts`,
      title:
        "burns once to the executor, whose release pays the address the asset and the gas share's ETH",
      proves: "One burn carries both the coin and the ETH.",
    },
    belowFloor: {
      file: "packages/wallet-features/test/flows/withdraw/withdrawQuoteView.test.ts",
      title: "counts an amount under the bridge's fixed fees as below the fee",
      proves: "An amount the fees would swallow cannot be sent.",
    },
    worseQuote: {
      file: `${web}/withdrawFlow.test.ts`,
      title:
        "burns nothing when the send's quote lands worse, and the review shows it as a changed fee",
      proves: "The user confirms a worse bridge price before the burn.",
    },
    screened: {
      file: `${web}/withdrawGateway.test.ts`,
      title: "screens a bridge-out recipient on its destination chain, and stops on a block",
      proves: "The check runs on the chain where the funds land.",
    },
    exits: {
      file: `${core}/withdrawalTracker.test.ts`,
      title:
        "offers a delayed withdrawal on the multi-step executor the swap exits, not the finalize",
      proves:
        "ETH, bridge and stablecoin routes all get the exits after the delay, and not before.",
    },
    routeReverts: {
      file: `${web}/swapRecovery.test.ts`,
      title:
        "simulates the committed release on the burn's portal, and reads a revert as a route that can't run",
      proves: "The wallet checks the route before it asks the user to pay gas for it.",
    },
    recoverSigned: {
      file: `${web}/swapRecovery.test.ts`,
      title: "opens the payload's commitment with the account's swap salt for the record's nonce",
      proves: "The wallet sends the recovery to the executor and marks the withdrawal Recovered.",
    },
    refunded: {
      file: `${core}/withdrawalTracker.bridgeOut.test.ts`,
      title: "settles a refund recovered to the refund account, with nothing left to recover",
      proves: "A bridge refund ends the withdrawal at the user's own account.",
    },
  },
}
