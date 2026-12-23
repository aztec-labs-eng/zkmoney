const spec = "packages/web-wallet/e2e/bridge/deposit.spec.ts"
const nonce = "packages/web-wallet/e2e/bridge/fresh-device-nonce.spec.ts"
const relayer = "packages/app-e2e/src/e2e_deposit_l1_operation_relayer.light.test.ts"
const recovery = "packages/app-e2e/src/sipa_recovery.test.ts"
const web = "packages/web-wallet/test/features/deposit"
const flows = "packages/wallet-features/src/flows"
const engine = "packages/front-core/src/engine/deposits"

export default {
  key: "deposit",
  group: "Funds in",
  order: 1,
  title: "Deposit to a one-time address",
  summary:
    "The wallet shows a fresh Ethereum address. Anyone can send USDC, USDT or DAI to it. A relayer sweeps the funds into the bridge, and the wallet claims them as a private balance.",
  starts: "a user with a name opens Deposit.",
  done: "the deposit record reads `claimed` and the balance includes the funds.",
  docs: ["packages/docs/content/deposit.md", "internal-docs/architecture/runtime-flows.md"],

  // Colors: blue is the wallet, gray is a person or an outside party, teal is an off-chain service,
  // orange is Ethereum, purple is Aztec.
  actors: [
    ["sender", "Sender's wallet", "gray"],
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["sipa", "Deposit address (SIPA)", "orange"],
    ["portal", "Oxide portal", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "derive a one-time address",
      screen: "address",
      say: "The wallet derives the address from a key only it holds. It takes one from its pool if one is ready.",
      code: [`${flows}/deposit/sipaAddresses.ts#deriveSipa`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "broadcast the sweep operation",
      say: "A sponsored transaction tells the relayers that the address exists. The user pays no gas.",
      code: [`${engine}/sipaBroadcasts.ts`],
    },
    {
      from: "sender",
      to: "sipa",
      label: "send USDC, USDT or DAI",
      screen: "waiting",
      say: "The sender makes a plain token transfer on Ethereum. The sheet waits for it.",
    },
    {
      from: "wallet",
      to: "sipa",
      label: "read the balance",
      dash: true,
      screen: "spotted",
      say: "The wallet reads Ethereum while the sheet is open, and shows the funds as soon as they land.",
      code: [`${flows}/deposit/sipaTasks.ts#sipaCheck`],
    },
    {
      from: "l2",
      to: "relayer",
      label: "sweep operation",
      dash: true,
      say: "Any Oxide relayer can pick up the operation.",
    },
    {
      from: "relayer",
      to: "sipa",
      label: "deploy and sweep",
      say: "The relayer deploys the address and sweeps it in one transaction. The deposit pays its tip.",
    },
    {
      from: "sipa",
      to: "portal",
      label: "swap to DAI, then deposit",
      say: "USDC and USDT are swapped to DAI. The funds enter the portal.",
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
      label: "claim the deposit",
      screen: "arrived",
      say: "The wallet finds the sweep, waits for its message to settle and claims it. The balance goes up.",
      code: [`${flows}/deposit/sipaTasks.ts#sipaClaim`],
    },
  ],

  // Each screen is a dev route of the wallet. scripts/screens.mjs captures it.
  screens: {
    address: { path: "/dev/mock/deposit/address" },
    waiting: { path: "/dev/mock/deposit/address-waiting" },
    spotted: { path: "/dev/mock/deposit/address-spotted" },
    arrived: { path: "/dev/mock/deposit/address-arrived" },
  },

  // `at` is the 1-based step the case leaves from.
  cases: [
    {
      id: "reopen",
      at: 1,
      when: "The user opens Deposit again after funding an address",
      then: "The wallet shows a different address, so two senders cannot be linked.",
      tests: ["happy"],
    },
    {
      id: "fresh_device",
      at: 1,
      when: "The same account opens on a new device",
      then: "The wallet skips every address the account already broadcast that day.",
      tests: ["freshDevice"],
      code: [`${flows}/deposit/sipaAddresses.ts#slotFloor`],
    },
    {
      id: "not_broadcast",
      at: 2,
      when: "The broadcast has not landed yet",
      then: "The sheet withholds the address and its copy button, and shows the broadcast's status.",
      tests: ["withheld"],
    },
    {
      id: "over_limit",
      at: 4,
      when: "The deposit is over the per-deposit limit",
      then: "Waiting does not help. Activity offers Recover, which sends it to an Ethereum address.",
      tests: ["overLimit"],
      code: ["packages/wallet-features/src/deposit/processingCopy.ts#processingCopy"],
    },
    {
      id: "no_capacity",
      at: 4,
      when: "The bridge has no deposit capacity left",
      then: "The funds stay at the address. The sheet says it waits for network capacity.",
      tests: ["noCapacity"],
      code: ["packages/wallet-features/src/deposit/processingCopy.ts#processingCopy"],
    },
    {
      id: "below_fee",
      at: 4,
      when: "The deposit is at or below the fee",
      then: "No sweep can move it. The user can send more to the same address, or recover it.",
      tests: ["unsweepable"],
      code: ["packages/wallet-features/src/deposit/unsweepableCopy.ts#unsweepableCopy"],
    },
    {
      id: "no_relayer",
      at: 6,
      when: "No relayer sweeps the deposit",
      then: "Activity offers Add to balance. The user submits the same sweep from an Ethereum wallet.",
      tests: ["selfSweep"],
      code: [`${engine}/sipaSweep.ts`, `${flows}/sipa/selfSweep.ts#selfSweep`],
    },
    {
      id: "race",
      at: 6,
      when: "The relayer sweeps while the user finishes the deposit by hand",
      then: "The wallet finds the address empty, sends nothing and closes the sheet.",
      tests: ["race"],
    },
    {
      id: "second",
      at: 6,
      when: "Someone pays an address that was already swept",
      then: "The relayer sweeps the address again.",
      tests: ["resweep"],
    },
    {
      id: "recover",
      at: 6,
      when: "The deposit can never be swept",
      then: "The user signs a recovery with the passkey, and the funds go to an Ethereum address.",
      tests: ["recoverToken"],
      code: [`${flows}/deposit/sipaRecovery.ts#recoverDeposit`],
    },
  ],

  headless: {
    interface: "ready",
    calls: [
      "packages/wallet-features/src/flows/deposit/depositScreenFlow.ts#openDepositScreenFlow",
      "packages/wallet-features/src/flows/deposit/sipaAddresses.ts#depositAddress",
    ],
    closest: {
      file: "packages/front-core/test/e2e/sipaRowSweeps.e2e.ts",
      title: "claims each row's sweep on its own L2 token, and a fresh device rebuilds both",
      misses: "The wallet's own address pool, broadcast and background tasks. CI does not run it.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already pays an address and spends the balance. A copy without the UI would run the same code.",
  },

  // `title` is copied from the test's source. The build fails if it no longer matches.
  tests: {
    unsweepable: {
      file: "packages/front-core/test/engine/feed/feedRules.test.ts",
      title: "always offers the exit to a deposit that can never be swept, however fresh",
      proves: "A deposit that no sweep can move offers Recover at once.",
    },
    happy: {
      file: spec,
      title: "deposit: a one-time address is swept into a spendable balance",
      proves:
        "The whole path: address, transfer, sweep, claim, Activity row, and a new address on the next visit.",
    },
    freshDevice: {
      file: nonce,
      title: "a fresh device skips every deposit slot this account already broadcast today",
      proves: "Two devices of one account never hand out the same address.",
    },
    sweep: {
      file: relayer,
      title: "sweeps a broadcast SIPA through the executor and pays the relayer the sweep tip",
      proves: "The real relayer deploys and sweeps the address, and the portal gets the rest.",
    },
    resweep: {
      file: relayer,
      title: "resweeps a later deposit into a swept SIPA",
      proves: "A second payment to a used address still reaches the portal.",
    },
    recoverToken: {
      file: recovery,
      title: "recovers an ERC20 with a passkey signature",
      proves: "The recovery contract accepts the passkey's signature and pays the funds out.",
    },
    withheld: {
      file: `${web}/depositAddressSheet.test.tsx`,
      title:
        "shows its broadcast's status in place of the address, code, copy, wallet funding and limits until it lands",
      proves: "The sheet shows no address before its broadcast lands.",
    },
    overLimit: {
      file: `${web}/depositAddressSheet.test.tsx`,
      title: "holds a deposit over the per-transaction limit for recovery from Activity",
      proves: "The sheet sends an oversized deposit to recovery.",
    },
    noCapacity: {
      file: `${web}/depositAddressSheet.test.tsx`,
      title: "waits for capacity, not an arrival, when a deposit lands on zero capacity",
      proves: "The sheet names the capacity wait.",
    },
    selfSweep: {
      file: `${web}/sipa/sipaSweep.test.ts`,
      title:
        "deploy-and-sweeps an undeployed SIPA through Multicall3, tipping the channel's target",
      proves: "The manual sweep builds the relayer's transaction.",
    },
    race: {
      file: `${web}/depositExitFlow.test.ts`,
      title: "closes on a deposit already swept, and reports any other fault under its exit",
      proves: "Losing the race to the relayer is not shown as a fault.",
    },
  },
}
