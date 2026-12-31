const spec = "packages/web-wallet/e2e/savings/balances.spec.ts"
const sky = "packages/tooling/sandbox-env/test/holdings/moves.sandbox.test.ts"
const vaults = "packages/tooling/sandbox-env/test/holdings/vaultMoves.sandbox.test.ts"
const sheet = "packages/web-wallet/test/features/savings/moveFundsSheet.test.tsx"
const flows = "packages/wallet-features/src/flows/savings"
const moves = "packages/front-core/src/core/services/moves"
const engine = "packages/front-core/src/engine"

const sheets = "/savings?demo=fresh&flowFixture=success&savingsFixture=skySwitch"
const funded = "/savings?demo=fresh&flowFixture=success&savingsFixture=funded"
const ready = "[data-testid=savings-balance]"
const typeAmount = [
  { action: "click", role: "button", name: "Add to Savings", exact: true },
  { action: "fill", label: "Amount to move", value: "1" },
  { action: "waitFor", selector: 'dialog button:has-text("Review"):enabled' },
]

export default {
  key: "savings",
  group: "Balances",
  order: 1,
  title: "Move funds into and out of Savings",
  summary:
    "Wallet holds DAI and Savings holds shares of a vault: Sky's sUSDS, or Steakhouse Prime USDC on Morpho. Each has its own Oxide portal. A move burns one side on Aztec, converts it on Ethereum in one transaction, and claims the other side on Aztec. The steps show a move in.",
  starts: "a user with DAI in Wallet opens Savings and selects Add to Savings.",
  done: "the move record reads `claimed`, and the balance of Savings includes the shares.",
  docs: ["internal-docs/bridge/savings-moves.md", "packages/docs/content/savings.md"],

  actors: [
    ["wallet", "zk.money wallet", "blue"],
    ["l2", "Aztec", "purple"],
    ["relayer", "Oxide relayer", "teal"],
    ["portals", "Oxide portals", "orange"],
    ["executor", "MultiStepExecutor", "orange"],
    ["vault", "Savings vault", "orange"],
  ],
  steps: [
    {
      from: "wallet",
      to: "wallet",
      label: "price the move",
      screen: "amount",
      say: "The user types an amount. The wallet prices the route on Ethereum, and shows the network fee and what lands.",
      code: [`${flows}/movePrice.ts#priceMove`],
    },
    {
      from: "wallet",
      to: "wallet",
      label: "review and confirm",
      screen: "review",
      say: "The user accepts the terms, selects Confirm move and approves with the passkey.",
    },
    {
      from: "wallet",
      to: "l2",
      label: "burn DAI to the executor",
      say: "The wallet saves the move, then burns the DAI in a sponsored transaction. The user pays no Aztec fee.",
      code: [`${moves}/openMoves.ts#openMoves`],
    },
    {
      from: "l2",
      to: "relayer",
      label: "proven burn",
      dash: true,
      screen: "moving",
      say: "The burn waits for its proof on Ethereum. The amount already counts in Savings on its way.",
      code: [`${engine}/feed/activityFeed.ts#arrivingFunds`],
    },
    {
      from: "relayer",
      to: "portals",
      label: "release the DAI",
      say: "A relayer releases the burn from the DAI portal, and earns the tip the move set aside.",
    },
    {
      from: "portals",
      to: "executor",
      label: "pay DAI and run the route",
      say: "The DAI goes to the executor, which runs the rest of the route in the same transaction.",
      code: [`${moves}/executorRoutes.ts#executorRoutes`],
    },
    {
      from: "executor",
      to: "vault",
      label: "convert the DAI, then deposit",
      say: "The Sky vault takes USDS and gives sUSDS. The Steakhouse vault takes USDC, which comes from Sky's PSM.",
    },
    {
      from: "executor",
      to: "portals",
      label: "deposit the vault shares",
      say: "The shares enter the vault's own portal. If any part of the route fails, the whole release reverts.",
    },
    {
      from: "portals",
      to: "l2",
      label: "L1 to L2 message",
      say: "The portal sends a message for the shares. The wallet finds the deposit in the release's transaction.",
      code: [`${moves}/settleMoves.ts#settleMoves`],
    },
    {
      from: "wallet",
      to: "l2",
      label: "claim the shares",
      screen: "claimed",
      say: "Once the message is on Aztec, the wallet claims the shares and reads the balance again.",
      code: [`${moves}/settleMoves.ts#settlePass`],
    },
  ],

  screens: {
    amount: { path: sheets, ready, steps: typeAmount },
    review: {
      path: sheets,
      ready,
      steps: [
        ...typeAmount,
        { action: "click", role: "button", name: "Review", exact: true },
        { action: "waitFor", role: "checkbox" },
      ],
    },
    moving: { path: funded, ready },
    claimed: {
      path: "/activity?account=savings&demo=fresh&flowFixture=success&savingsFixture=delayed",
      steps: [
        { action: "click", role: "button", name: "Open move details", nth: 1 },
        { action: "waitFor", role: "dialog", name: "Move details" },
      ],
    },
  },

  cases: [
    {
      id: "move_out",
      at: 1,
      when: "The user selects Move to Wallet",
      then: "Shares burn, the vault redeems them, and DAI lands in Wallet less the fees. The Steakhouse vault's USDC becomes DAI on Uniswap.",
      tests: ["happy", "skyOut"],
      code: [`${flows}/moveRules.ts#savingsMoveDraft`],
    },
    {
      id: "fee_on_top",
      at: 1,
      when: "The amount plus its fee is more than Wallet holds",
      then: "Review stays off, and the sheet names the total. The fee of a move in goes on top of the amount.",
      tests: ["overspend"],
      code: [`${flows}/moveRules.ts#savingsMoveProblems`],
    },
    {
      id: "max",
      at: 1,
      when: "The user moves everything with MAX",
      then: "The whole balance burns, past the cent the field shows. The fee comes out of what lands.",
      tests: ["maxIn"],
    },
    {
      id: "over_limit",
      at: 1,
      when: "A move in plus its fee is over the withdrawal limit",
      then: "The sheet says it is over the limit, and Review stays off. The funds stay in Wallet.",
      tests: ["limit"],
      code: [`${flows}/moveRules.ts#savingsMoveProblems`],
    },
    {
      id: "fee_rose",
      at: 3,
      when: "The move would now land less than the review showed",
      then: "The wallet sends nothing. The review shows the new fee, and the user confirms again.",
      tests: ["feeRose"],
      code: [`${moves}/openMoves.ts#openMoves`],
    },
    {
      id: "release_late",
      at: 5,
      when: "No relayer releases the burn within an hour of its proof",
      then: "Activity shows Delayed. The user can release the move from an Ethereum wallet, or recover it.",
      tests: ["late"],
      code: [
        `${engine}/moves/moveState.ts#selectMoveState`,
        `${engine}/feed/feedRules.ts#moveExitOffer`,
      ],
    },
    {
      id: "recover_in",
      at: 7,
      when: "The vault refuses a move in, and the user recovers it",
      then: "The burn stays unspent until then. The DAI goes to an Ethereum address the user names.",
      tests: ["recoverIn"],
      code: [`${moves}/openMoves.ts#openMoves`],
    },
    {
      id: "recover_out",
      at: 7,
      when: "The vault refuses a move out, and the user recovers it",
      then: "The recovery pays the vault's shares, not DAI, to an Ethereum address.",
      tests: ["recoverOut"],
    },
    {
      id: "race",
      at: 5,
      when: "The relayer releases the move before the user recovers it",
      then: "The wallet refuses the recovery, and the move settles as usual.",
      tests: ["race"],
    },
    {
      id: "new_device",
      at: 9,
      when: "The user opens the account on a new device",
      then: "The wallet rebuilds its moves from the chain, and the balances climb without a jump.",
      tests: ["happy", "rebuild"],
      code: [`${moves}/replayMoves.ts#replayPass`],
    },
    {
      id: "unlisted",
      at: 1,
      when: "The wallet no longer lists the vault",
      then: "Shares can still move out. The wallet refuses a move in.",
      tests: ["unlisted"],
    },
    {
      id: "switch",
      at: 1,
      when: "The user moves shares from one vault to another",
      then: "One burn takes them straight across. They do not pass through Wallet.",
      tests: ["swap"],
      code: [`${moves}/openMoves.ts#openMoves`],
    },
  ],

  headless: {
    interface: "close",
    calls: [
      "packages/wallet-features/src/flows/savings/movesSession.ts#movesPorts",
      "packages/front-core/src/core/services/moves/openMoves.ts#openMoves",
    ],
    inUi: [
      "The sheet quotes again when the price changes, and records that the user accepted the terms.",
    ],
    closest: {
      file: "packages/tooling/sandbox-env/test/holdings/moves.sandbox.test.ts",
      title: "moves funds in: the burn leaves Main and the deposit lands as shares",
      misses:
        "The wallet's own account, its sponsored fee and the limit check. A test account stands in.",
    },
    verdict: "skip",
    why: "A UI E2E test in CI already moves funds in and out. Tests without the UI cover fees, late moves and recovery with a test account. CI does not run the tests of recovery, unlisted vaults and vault switches: a person runs them with test:sandbox:vault.",
  },

  tests: {
    happy: {
      file: spec,
      title: "savings: a recovered wallet climbs to its balances without jumping",
      proves:
        "Two moves in and two out through the real sheet. No balance dips or overshoots, and a wiped device reads them back. It does not check fees, limits, late moves or recovery.",
    },
    skyOut: {
      file: sky,
      title: "moves every share back out to Main",
      proves: "A move out burns every share, and its DAI lands in Wallet.",
    },
    rebuild: {
      file: sky,
      title: "rebuilds the same moves from the chain on an empty database",
      proves: "A device with no records finds the same moves.",
    },
    recoverIn: {
      file: vaults,
      title:
        "recovers a move in that its paused vault holds past the relayer's wait, paying the base token on L1",
      proves: "Recovery is refused before the wait ends, then pays the whole burn on Ethereum.",
    },
    recoverOut: {
      file: vaults,
      title:
        "recovers a move out that its paused vault holds past the relayer's wait, paying the shares on L1",
      proves: "A stuck move out pays its shares on Ethereum.",
    },
    race: {
      file: vaults,
      title:
        "refuses the recovery of a move the relayer released first once its vault unpaused, and settles it",
      proves: "A released move cannot be recovered too, and reaches `claimed`.",
    },
    unlisted: {
      file: vaults,
      title: "moves out of a vault the profile no longer lists, and refuses a move in",
      proves: "A vault that leaves the list still lets its shares out.",
    },
    swap: {
      file: vaults,
      title: "swaps one vault's shares into the other in one burn",
      proves: "A switch between two sandbox vaults settles from one burn.",
    },
    overspend: {
      file: sheet,
      title: "stops a move in whose fee on top would overspend, and says so with the total",
      proves: "The sheet counts the fee before it allows Review.",
    },
    maxIn: {
      file: sheet,
      title: "moves in the whole DAI balance for MAX, past the cent the field shows",
      proves: "MAX sends the exact balance.",
    },
    limit: {
      file: sheet,
      title: "applies Main's withdrawal limit to the amount plus the fee",
      proves: "The sheet shows the limit notice and keeps Review off.",
    },
    feeRose: {
      file: sheet,
      title:
        "shows the fee taken again when the move refuses a changed quote, and prices from it after",
      proves: "The review replaces the old fee with the new one.",
    },
    late: {
      file: "packages/web-wallet/test/features/withdraw/swapExitSheet.test.tsx",
      title: "offers a late executor move's release, which runs its route, and recovery beside it",
      proves: "The sheet of a late move offers both ways out.",
    },
  },
}
