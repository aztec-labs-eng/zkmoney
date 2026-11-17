/**
 * An account's Savings moves in the engine: after sign-in the transfer scan reads each holding's
 * share token, a move another device made is rebuilt and settled, and a pending one settles, with
 * neither reaching a send or an L1 step. The withdrawal rescan reads the Sky share tokens, and its
 * sighting of a vault move's burn binds the vault's rail on the page's moves ports. A move whose burn
 * a killed launch left proving fails with that burn's withdrawal. The page refuses a move's own L1
 * step and a burn over its cap. A burn rides the account's ClaimFPC rail, which a refused one fails
 * its record in the words of. A move out connects its Savings token's co-signer at the token's own
 * fleet and portal, once for each, and the activity lists a move's burn as no withdrawal of its own.
 */
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createBalanceStore,
  createCatchUp,
  createMilestones,
  createMoveStore,
  createOperations,
  createProver,
  createWithdrawals,
  fixed,
  memoryBackend,
  memoryStore,
  moveSummary,
  openDatabase,
  openSessionCore,
  service,
  type BurnRequest,
  type ChainReads,
  type MovePorts,
  type MoveStore,
  type MovesAccount,
  type MovesPage,
  type Service,
  type TransferScan,
  type Withdrawals,
} from "@obsidion/front-core"
import type {
  ClaimSponsorContext,
  ObsidionAccount,
  ObsidionWallet,
  RegisteredTeeSigner,
  TokenService,
} from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Address, type Hex, type PublicClient } from "viem"
import { openActivity } from "../src/app/activity"
import type { OpenedAccount } from "../src/app/engine"
import { accountMoves, openSavingsTasks, pagePlatform, tokenCoSigners } from "../src/app/moves"
import type { WithdrawalsDeps } from "../src/app/withdrawals"
import {
  DAI_PORTAL,
  SKY_HOLDING,
  VAULT_HOLDING,
} from "../../front-core/test/services/moves/fixtures"
import { moveWorld, runRoute, type MoveWorld } from "../../front-core/test/services/moves/moveWorld"
import { account, holding, running, SIGN_IN } from "./harness"

const ADDRESS = `0x${"1f".repeat(32)}`
const TOKEN = `0x${"2a".repeat(32)}`
const MAIN = `0x${"a1".repeat(20)}` as Address
const TARGET = `0x${"7e".repeat(20)}` as Address
const RECOVERY = `0x${"aa".repeat(20)}` as Address
const CALL = { to: `0x${"c0".repeat(20)}` as Address, data: "0x01" as Hex }
const NONE = { records: [], loaded: true, failed: false }
/** Main's deployment, as the withdrawal rescan reads it. */
const TUPLE = {
  portal: DAI_PORTAL,
  token: `0x${"da".repeat(20)}`,
  l2Token: TOKEN,
  plainWithdrawalExecutor: getAddress(`0x${"e8".repeat(20)}`),
} as OxideEnvTuple

const ends: (() => void)[] = []
afterEach(() => {
  for (const end of ends.splice(0)) end()
})

/**
 * The world's ports as a Task gets them: its rails, and its account with every member refusing
 * that reaches a send-path port or an L1 step. A burn reads the move's summary, its sponsor, its
 * limit and its co-signer, and a release reads the co-signer too. `reached` keeps each refusal it
 * meets.
 */
function tasksOnly(world: MoveWorld, reached: string[]): MovePorts {
  const refuse = (what: string) => async (): Promise<never> => {
    reached.push(what)
    throw new Error(`a move's Task reached its ${what}`)
  }
  const account: MovesAccount = {
    ...world.ports.account,
    burn: refuse("burn: its summary, sponsor, limit and co-signer"),
    releaseArgs: refuse("release: its co-signer"),
    runRoute: refuse("route's run"),
    recovery: { sign: refuse("recovery's signature"), send: refuse("recovery") },
  }
  return { rails: world.ports.rails, account }
}

/**
 * The engine, signed in to an account whose moves are `world`'s, while the app listens. `holdings`:
 * the share tokens of the deployment's holdings, which `scan` reads.
 */
async function signIn(
  world: MoveWorld,
  ports: Service<MovePorts>,
  {
    catchUp = createCatchUp(),
    holdings = [] as string[],
    scan = { alsoRead: () => {}, refreshBalance: async () => {} } as Pick<
      TransferScan,
      "alsoRead" | "refreshBalance"
    >,
    withdrawalTasks = (() => []) as OpenedAccount["withdrawalTasks"],
    withdrawals = undefined as Withdrawals | undefined,
  } = {},
) {
  const milestones = createMilestones({ catchUp, sinceLoad: () => 0 })
  const deployment = { holdings: holdings.map((l2Token) => ({ held: { l2Token } })), rejected: [] }
  const held = account({
    milestones,
    withdrawalTasks,
    ...(withdrawals && { withdrawals }),
    savingsTasks: openSavingsTasks({
      ...world.deps,
      wallet: fixed("wallet", {} as ObsidionWallet),
      account: fixed("account", {} as ObsidionAccount),
      holdings: { read: async () => deployment } as unknown as Pick<ChainReads["holdings"], "read">,
      shareToken: async (l2Token) =>
        ({ tokenAddress: { toString: () => l2Token } } as unknown as TokenService),
      scan,
      milestones,
      ports: () => ports,
    }),
  })
  const page = running(holding(held))
  ends.push(page.stop, () => page.engine.close())
  expect(await page.request("signIn", SIGN_IN)).toMatchObject({ ok: true })
  return milestones
}

describe("the engine's moves", () => {
  it.each([
    { name: "rebuild and settle a move another device made", device: "another" },
    { name: "settle a move this device left pending", device: "this" },
  ] as const)("$name, and reach no send or L1 step", async ({ device }) => {
    const first = await moveWorld()
    const made = await first.service.add(SKY_HOLDING.id, 100n, "op-1")
    await runRoute(first, made, { assets: 97n, deposit: 90n })
    const world =
      device === "this" ? first : await moveWorld({ l1: first.l1, account: first.account })
    const reached: string[] = []

    await signIn(world, fixed("ports", tasksOnly(world, reached)))

    // A rebuilt move is a new record of the same nonce.
    const move = () => world.moves.view.get().records.find((m) => m.nonce === made.nonce)
    await vi.waitFor(() => expect(move()).toMatchObject({ phase: "claimed" }), { timeout: 5_000 })
    expect(reached).toEqual([])
  })

  it("hand the withdrawal rescan each Sky share token", async () => {
    const world = await moveWorld()
    const { wiring, asked } = pagePorts({ holdings: [SKY_HOLDING, VAULT_HOLDING] })

    await signIn(world, fixed("ports", tasksOnly(world, [])), {
      withdrawalTasks: rescanTasks(wiring),
    })

    await vi.waitFor(() => expect(asked).toEqual([SKY_HOLDING.held.l2Token]), { timeout: 5_000 })
  })

  it("bind the vault's rail once the withdrawal rescan sights a vault move's burn, with the vault unlisted, no shares held and no record here", async () => {
    const world = await moveWorld()
    const { wiring, ports } = pagePorts({ holdings: [VAULT_HOLDING] })
    const { rails } = await ports.ready()
    const bound = () => rails.get().flatMap((rail) => rail((r) => r.holdings.map((h) => h.id)))
    expect(bound()).toEqual([])

    await signIn(world, fixed("ports", tasksOnly(world, [])), {
      withdrawalTasks: rescanTasks(wiring, `0x${"0b".repeat(32)}`),
    })

    await vi.waitFor(() => expect(bound()).toEqual([VAULT_HOLDING.id]), { timeout: 5_000 })
  })

  it("fail a move whose burn an earlier launch left proving, once that launch's withdrawal fails", async () => {
    const first = await moveWorld()
    // The earlier launch was killed while the burn proved: its record holds no hash.
    const proving = { ...first.account, burn: () => new Promise<never>(() => {}) }
    const world = await moveWorld({ l1: first.l1, account: proving })
    void world.service.add(SKY_HOLDING.id, 100n, "op-1")
    await vi.waitFor(async () => expect(await world.withdrawals.all()).toHaveLength(1))

    await signIn(world, fixed("ports", tasksOnly(world, [])), { withdrawals: world.withdrawals })

    await vi.waitFor(
      () =>
        expect(world.moves.view.get().records).toMatchObject([
          { phase: "failed", failure: { code: "withdrawal.interrupted" } },
        ]),
      { timeout: 5_000 },
    )
  })

  it("hold the boot sync until they are replayed", async () => {
    const world = await moveWorld()
    let open!: () => void
    const opened = new Promise<void>((resolve) => (open = resolve))
    const ports = service("ports", { from: [], retry: "manual" }, async () => {
      await opened
      return tasksOnly(world, [])
    })
    const catchUp = createCatchUp()
    // A scan that rebuilds the history before the first balance opens the boot sync.
    const rebuilt = catchUp.begin()

    const milestones = await signIn(world, ports, { catchUp })
    rebuilt()
    await vi.waitFor(() => expect(milestones.reached("depositsReplayed")).toBe(true))

    expect(milestones.reached("movesReplayed")).toBe(false)
    open()
    await vi.waitFor(() => expect(milestones.reached("movesReplayed")).toBe(true))
  })
})

describe("the engine's Savings lookup", () => {
  it("has the transfer scan read each share token once, however many holdings name it", async () => {
    const world = await moveWorld()
    const share = (byte: string) => `0x${byte.repeat(32)}`
    const read: string[] = []
    const scan = {
      alsoRead: (token: string) => void read.push(token),
      refreshBalance: async () => {},
    }

    await signIn(world, fixed("ports", tasksOnly(world, [])), {
      holdings: [share("b1"), share("b2"), share("B1")],
      scan,
    })

    await vi.waitFor(() => expect(new Set(read)).toEqual(new Set([share("b1"), share("b2")])))
    expect(read).toHaveLength(2)
  })
})

/**
 * The account's withdrawal Tasks as `account.ts` opens them through `wiring`. Main's burns are
 * none, and `sighted` is a vault move's burn, which the node's source leaves out and sights, as it
 * does every burn whose memo names a vault move.
 */
function rescanTasks(wiring: ReturnType<typeof accountMoves>, sighted?: string) {
  const db = openDatabase(memoryBackend())
  const now = () => Date.now()
  const read = (value: unknown) => () => ({ read: async () => value })
  const withdrawals = wiring.withdrawals({
    db,
    now,
    wallet: { networkId: "0xnet", pxe: { sync: async () => {} } } as unknown as ObsidionWallet,
    account: { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount,
    token: {
      fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
      getTokenContract: async () => ({}),
    } as unknown as TokenService,
    rails: async () => null,
    chain: {
      oxideTuple: read(TUPLE)(),
      tokenMetadata: read({ symbol: "DAI", decimals: 18 }),
      tokenImmutablesOf: read({ portal: TUPLE.portal }),
      portalDomain: read({}),
      withdrawalExecutorAt: read({}),
    } as unknown as WithdrawalsDeps["chain"],
    events: (source) => {
      const listWithdrawals = async () => {
        if (sighted) source.onSighted?.(sighted)
        return []
      }
      return {
        headBlock: async () => 100,
        listWithdrawals,
        scanWithdrawals: async () => ({ withdrawals: await listWithdrawals(), unread: [] }),
        blockTimestampMs: async () => undefined,
      }
    },
  })
  const session = openSessionCore({
    db,
    now,
    sinceLoad: () => 0,
    catchUp: createCatchUp(),
    account: true,
    slice: withdrawals.slice,
  })
  return withdrawals.tasks(session)
}

/** The registered rail's context. */
const SPONSOR = { railId: 1 } as unknown as ClaimSponsorContext
const HASH = `0x${"b0".repeat(32)}`

/**
 * The account's ClaimFPC rail, keeping each sponsor it gives and each it notes mined, and Main's
 * token, whose burn keeps the sponsor it pays with, then throws `refused` or waits for `mine`.
 */
function onRail(refused?: Error) {
  const given: ClaimSponsorContext[] = []
  const noted: ClaimSponsorContext[] = []
  const paid: ClaimSponsorContext[] = []
  let mine!: () => void
  const mined = new Promise<void>((resolve) => (mine = resolve))
  const sponsorship = {
    sponsor: async () => (given.push(SPONSOR), SPONSOR),
    sponsorMined: (sponsor: ClaimSponsorContext) => void noted.push(sponsor),
  }
  const main = {
    getBalance: async () => 100n,
    fetchTokenInformation: async () => ({ symbol: "DAI", decimals: 18 }),
    async exitToL1PrivateSponsored(
      _recipient: unknown,
      _amount: string,
      sponsor: ClaimSponsorContext,
    ) {
      paid.push(sponsor)
      if (refused) throw refused
      await mined
      return { txHash: HASH, blockNumber: 7 }
    },
  }
  return { sponsorship, main, given, noted, paid, mine }
}

/**
 * The account's moves as `account.ts` wires them: `accountMoves` over a deployment of `holdings`,
 * none of which the profile lists, and its ports on the page's platform over `l1` and the account's
 * `sponsorship`, with `main` its Main token and `teeSignerOfToken` its co-signers. `asked` keeps each token the page's token services
 * are asked for.
 */
function pagePorts({
  holdings = [] as readonly unknown[],
  moves = createMoveStore(openDatabase(memoryBackend())),
  l1 = {} as PublicClient,
  sponsorship = onRail().sponsorship as Parameters<typeof pagePlatform>[0]["sponsorship"],
  main = { getBalance: async () => 100n } as object,
  teeSignerOfToken = (() =>
    Promise.reject(new Error("no co-signer"))) as MovesPage["chain"]["teeSignerOfToken"],
} = {}) {
  const db = openDatabase(memoryBackend())
  const now = () => 5_000
  const withdrawals = createWithdrawals({ db, now })
  const operations = createOperations({ db, now })
  const account = { getAddress: () => ADDRESS, getCompleteAddress: () => ADDRESS }
  const asked: string[] = []
  const signed: RegisteredTeeSigner[] = []
  const share = {
    fetchTokenInformation: async () => ({ symbol: "sUSDS", decimals: 18 }),
    getTokenContract: async () => ({}),
    getBalance: async () => 100n,
    setTeeSigner: (signer: RegisteredTeeSigner) => void signed.push(signer),
  }
  const wiring = accountMoves({
    config: { holdings: undefined, network: "sandbox", l1ChainId: 1 },
    tokenServices: (_account: ObsidionAccount, l2Token: string) => (
      asked.push(l2Token), fixed("token", share)
    ),
    chain: {
      holdings: { read: async () => ({ holdings, rejected: [] }) },
      oxideTuple: { read: async () => ({ portal: MAIN }) },
      txAmountCap: () => ({ read: async () => 1_000n }),
      teeSignerOfToken,
    },
  } as unknown as MovesPage)
  const ports = wiring.ports({
    wallet: fixed("wallet", {
      networkId: "0x01",
      node: { getTxReceipt: () => Promise.reject(new Error("offline")) },
    }),
    account: fixed("account", account),
    token: fixed("token", main),
    contractService: fixed("contractService", {}),
    withdrawals,
    withdrawalTracker: { name: "withdrawalTracker" },
    operations,
    moves,
    db,
    wake: () => undefined,
    balances: memoryStore(NONE).readonly,
    page: { now, prover: createProver({ now }) },
    platform: pagePlatform({ secret: new Fr(1n), l1, recoveryAccount: RECOVERY, sponsorship }),
  } as unknown as Parameters<typeof wiring.ports>[0])
  ends.push(() => ports.close())
  return { wiring, ports, withdrawals, operations, asked, signed }
}

/** The account's moves ports over the page's platform, with no holding bound. */
async function pageMoves(over: Parameters<typeof pagePorts>[0] = {}) {
  const { ports, withdrawals, operations, signed } = pagePorts(over)
  return { moves: (await ports.ready()).account, withdrawals, operations, signed }
}

/** A burn into Savings from Main's bridge. */
const burn = {
  direction: "in",
  source: { portal: MAIN, l2Token: TOKEN, tuple: {} },
  amount: 1n,
  operationId: "op-in",
  withdrawalLocalId: "wd-in",
  holdingId: SKY_HOLDING.id,
} as unknown as BurnRequest

describe("the page's moves ports", () => {
  it.each([
    { step: "a route's run", run: (moves: MovesAccount) => moves.runRoute(CALL, TARGET) },
    { step: "a recovery", run: (moves: MovesAccount) => moves.recovery.send(CALL, TARGET) },
    { step: "a recovery's signature", run: (moves: MovesAccount) => moves.recovery.sign("0x22") },
  ])("refuse $step, which needs the person's own Ethereum wallet", async ({ run }) => {
    const { moves } = await pageMoves()
    await expect(run(moves)).rejects.toMatchObject({ code: "move.l1WalletNeeded" })
  })

  it.each([
    { name: "a burn over its portal's cap", amount: 2_000n, code: "move.overNetworkLimit" },
    {
      name: "a burn whose sponsor the rail refuses",
      amount: 1n,
      code: "config.invalid",
      sponsorship: {
        sponsor: () =>
          Promise.reject(new WalletError("config.invalid", "the rail gates on a pass")),
        sponsorMined: () => undefined,
      },
    },
  ])(
    "refuse $name, before it proves, and leave no record",
    async ({ amount, code, sponsorship }) => {
      const { moves, withdrawals, operations } = await pageMoves(sponsorship && { sponsorship })
      const summaries = new Set<string>()
      const off = operations.view.subscribe(() =>
        operations.view.get().records.forEach(({ summary }) => summaries.add(summary)),
      )
      await expect(moves.burn({ ...burn, amount })).rejects.toMatchObject({ code })
      off()
      expect({
        summaries: [...summaries],
        withdrawals: await withdrawals.all(),
        operations: operations.view.get().records,
      }).toEqual({ summaries: [moveSummary("in", amount)], withdrawals: [], operations: [] })
    },
  )
})

/** A burn into Savings from Main's bridge that pays a Sky escrow. */
const sponsored = {
  ...burn,
  nonce: "0x01",
  target: TARGET,
  releaseTip: 1n,
  withdrawal: {
    escrow: {
      memo: {
        sky: {
          factory: `0x${"fa".repeat(20)}`,
          recipientCommitment: `0x${"01".repeat(32)}`,
          recoveryCommitment: `0x${"02".repeat(32)}`,
          relayerTip: 1n,
          nonce: "0x01",
        },
      },
    },
  },
} as unknown as BurnRequest

describe("a move's burn on the account's ClaimFPC rail", () => {
  it("pays with the sponsor the rail gives, and notes it only once the burn is mined", async () => {
    const rail = onRail()
    const { moves, withdrawals } = await pageMoves(rail)
    const burned = moves.burn(sponsored)
    await vi.waitFor(() => expect(rail.paid).toEqual([SPONSOR]))
    expect(rail.noted).toEqual([])
    rail.mine()
    expect(await burned).toEqual({ txHash: HASH, blockNumber: 7 })
    expect({
      given: rail.given,
      noted: rail.noted,
      record: await withdrawals.get(sponsored.withdrawalLocalId),
    }).toMatchObject({ given: [SPONSOR], noted: [SPONSOR], record: { phase: "l2_mined" } })
  })

  it.each([
    ["Insufficient fee payer balance (required=2, available=1)", "sponsorship.paused"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
  ])("fails a burn the ClaimFPC refused for %s as %s, and notes no sponsor", async (text, code) => {
    const refused = new Error("Proving failed", { cause: new Error(text) })
    const rail = onRail(refused)
    const { moves, withdrawals } = await pageMoves(rail)
    await expect(moves.burn(sponsored)).rejects.toBe(refused)
    expect({
      record: await withdrawals.get(sponsored.withdrawalLocalId),
      noted: rail.noted,
    }).toMatchObject({ record: { phase: "failed", failure: { code } }, noted: [] })
  })
})

/** The Savings token, on its own bridge: a portal and a fleet that are not Main's. */
const SHARE = `0x${"5e".repeat(32)}`
const SAVINGS_PORTAL = getAddress(`0x${"5a".repeat(20)}`)
const FLEETS: Record<string, string> = {
  [TOKEN]: "https://main.fleet",
  [SHARE]: "https://savings.fleet",
}
const PORTALS: Record<string, Address> = { [TOKEN]: MAIN, [SHARE]: SAVINGS_PORTAL }
const SIGNER = { name: "Savings co-signer" } as unknown as RegisteredTeeSigner

/** Each token's co-signer over its own bridge, keeping each fleet and portal connected. The first `fails` connects throw. */
function coSigned(fails = 0) {
  const connected: [string, Hex][] = []
  let failing = fails
  const chain = {
    bridgeOfToken: (token: string) => ({ read: async () => ({ enclaveUrl: FLEETS[token] }) }),
    tokenImmutablesOf: (token: string) => ({
      read: async () => ({ portal: { toString: () => PORTALS[token] } }),
    }),
  } as unknown as Parameters<typeof tokenCoSigners>[0]
  const teeSignerOfToken = tokenCoSigners(chain, async (fleet, portal) => {
    connected.push([fleet, portal])
    if (failing-- > 0) throw new Error("the fleet is down")
    return SIGNER
  })
  return { teeSignerOfToken, connected }
}

/** A burn out of Savings over its portal's cap: it connects its co-signer, then refuses. */
const out = {
  direction: "out",
  source: { portal: SAVINGS_PORTAL, l2Token: SHARE, tuple: {} },
  amount: 2_000n,
  operationId: "op-out",
  withdrawalLocalId: "wd-out",
  holdingId: SKY_HOLDING.id,
} as unknown as BurnRequest

describe("a move out's co-signer", () => {
  it("connects at its Savings token's own fleet and portal, not Main's, and signs with it", async () => {
    const { teeSignerOfToken, connected } = coSigned()
    const { moves, signed } = await pageMoves({ teeSignerOfToken })
    await expect(moves.burn(out)).rejects.toMatchObject({ code: "move.overNetworkLimit" })
    expect({ connected, signed }).toEqual({
      connected: [["https://savings.fleet", SAVINGS_PORTAL]],
      signed: [SIGNER],
    })
  })

  it("connects once for its fleet and portal: a second move out signs with the same signer", async () => {
    const { teeSignerOfToken, connected } = coSigned()
    const { moves, signed } = await pageMoves({ teeSignerOfToken })
    await expect(moves.burn(out)).rejects.toMatchObject({ code: "move.overNetworkLimit" })
    await expect(moves.burn({ ...out, operationId: "op-out-2" })).rejects.toMatchObject({
      code: "move.overNetworkLimit",
    })
    expect({ connected: connected.length, signed }).toEqual({
      connected: 1,
      signed: [SIGNER, SIGNER],
    })
  })

  it("refuses a move out whose co-signer fails to connect, with move.signerUnreachable, and connects again on the next", async () => {
    const { teeSignerOfToken, connected } = coSigned(1)
    const { moves, signed, withdrawals } = await pageMoves({ teeSignerOfToken })
    await expect(moves.burn(out)).rejects.toMatchObject({ code: "move.signerUnreachable" })
    expect(signed).toEqual([])
    await expect(moves.burn({ ...out, operationId: "op-out-2" })).rejects.toMatchObject({
      code: "move.overNetworkLimit",
    })
    expect({ connected: connected.length, signed, records: await withdrawals.all() }).toEqual({
      connected: 2,
      signed: [SIGNER],
      records: [],
    })
  })
})

/** The account's activity over `world`'s withdrawals and `moves`. */
function activityOf(world: MoveWorld, moves: Pick<MoveStore, "view">) {
  const now = () => world.clock.now
  const catchUp = createCatchUp()
  const core = openSessionCore({ db: world.db, now, sinceLoad: () => 0, catchUp, account: true })
  const activity = openActivity({
    db: world.db,
    now,
    transfers: core.transfers,
    links: core.paylinks,
    catchUp,
    visible: memoryStore(true).readonly,
    balance: { store: createBalanceStore({ db: world.db, now }), scope: "scope" },
    milestones: core.milestones,
    wallet: { networkId: "0xnet" } as ObsidionWallet,
    account: { getAddress: () => ({ toString: () => ADDRESS }) } as unknown as ObsidionAccount,
    token: {} as never,
    info: { address: TOKEN, symbol: "DAI", decimals: 18 },
    contracts: {} as never,
    deposits: core.sipaDeposits,
    operations: core.operations,
    withdrawals: world.withdrawals,
    moves,
    movesReplayed: memoryStore(true).readonly,
    l1ChainId: 1,
    masterSecret: new Fr(1n),
    network: Network.SANDBOX,
    nodeUrl: "http://node.test",
    resolveTag: async () => {
      throw new Error("no name resolves here")
    },
    contacts: core.contacts,
    linkFor: () => "",
  })
  ends.push(() => activity.scan.dispose())
  return activity
}

describe("the account's activity", () => {
  it.each([
    { name: "lists a move's burn as no withdrawal", moved: true, kinds: [] },
    { name: "lists a burn no move sent as a withdrawal", moved: false, kinds: ["withdrawal"] },
  ])("$name", async ({ moved, kinds }) => {
    const world = await moveWorld()
    await world.service.add(SKY_HOLDING.id, 100n, "op-1")
    const moves = moved ? world.moves : createMoveStore(openDatabase(memoryBackend()))
    const { list } = activityOf(world, moves)
    ends.push(list.subscribe(() => {}))

    await vi.waitFor(() => expect(list.get().complete).toBe(true))
    expect(list.get().items.map((item) => item.kind)).toEqual(kinds)
  })
})
