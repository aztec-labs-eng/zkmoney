// @vitest-environment node
/** What a verified account's withdrawal over the published limit does, from its plan to its end. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatUnits, type Address } from "viem"
import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { directQuote, userFlowActive } from "@obsidion/front-core"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import {
  CENT,
  selectWithdrawQuote,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { withdrawInitial } from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import type { WithdrawState } from "@obsidion/wallet-features/flows/withdraw/withdrawTransition"
import { withdrawVerifiedCeiling } from "@obsidion/wallet-features/flows/withdrawVerified"
import { DEMO_PORTAL } from "../../../src/dev/fakeL1Rpc"
import { balancesOf } from "../../support/balances"
import { assignReads } from "../../support/fakeReads"
import { testSession } from "../../support/operations"
import { closeTestSession } from "../../support/page"
import { LIMIT, LIMIT_USD } from "../../support/publicLimit"
import { tierAt } from "../../support/verifiedDeployment"
import {
  CAPACITY,
  EXECUTOR,
  HELD,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  PER_CALL_POLICY,
  PUBLISHED,
  RECIPIENT,
  expectAsReviewed,
  openVerifiedPage,
  planOf,
  wallet,
} from "../../support/verifiedWithdrawal"

beforeEach(openVerifiedPage)
afterEach(closeTestSession)

const unread = async () => {
  throw new Error("node down")
}
/** A credential that ends this second, by the page's clock. */
const ended = async () => ({ validUntil: Math.floor(testSession().page.now() / 1000) })

/** The most one transaction carries, which is under the tier's limit. */
const CARRIED = BigInt(CAPACITY) * NETWORK_MAX
const FRESH = { fresh: true }
const PER_CALL = { policies: [PER_CALL_POLICY] }

const USDC_DECIMALS = stablecoinPayoutDecimals("USDC")
const SWAP = {
  kind: "swap",
  quote: {
    relayerTip: 0n,
    amountOut: BigInt(LIMIT) * 10n ** BigInt(USDC_DECIMALS),
    decimals: USDC_DECIMALS,
    floorAtomic: MESSAGE_FEE,
  },
} as const

describe("one withdrawal over the published limit", () => {
  it.each([
    ["one unit over the published limit", {}, planOf(PUBLISHED + 1n)],
    ["one unit over it, to a fresh address", {}, planOf(PUBLISHED + 1n, FRESH)],
    ["the network's maximum", {}, planOf(NETWORK_MAX)],
    ["the network's maximum on a policy that budgets each call", PER_CALL, planOf(NETWORK_MAX)],
    ["one unit over that", {}, planOf(NETWORK_MAX + 1n)],
    ["an amount its messages do not share evenly", {}, planOf(3n * NETWORK_MAX - 2n * CENT)],
    ["all that one transaction carries", {}, planOf(CARRIED)],
    ["all that one carries, to a fresh address", {}, planOf(CARRIED, FRESH)],
    ["all that one carries, at Standard", {}, planOf(CARRIED, {}, 0n)],
  ])("goes out whole for a verified account's DAI: %s", async (_case, given, plan) => {
    const { send, outcome } = wallet(given)
    await send(plan)
    expectAsReviewed(await outcome(), plan)
  })

  it("reads no credential for a withdrawal the published limit allows", async () => {
    const { session, send, outcome } = wallet({ credential: unread })
    const plan = planOf(PUBLISHED)
    await send(plan)
    expect(session.credential?.get().status).toBe("pending")
    expectAsReviewed(await outcome(), plan)
  })

  it.each([
    ["DAI without a credential", null, {}],
    ["DAI with a credential that has ended", ended, {}],
    ["DAI to a fresh address without a credential", null, { fresh: true }],
    ["a USDC payout", HELD, { coin: "USDC", route: SWAP }],
    ["a USDC payout to a fresh address", HELD, { coin: "USDC", route: SWAP, fresh: true }],
    ["DAI with a gas share", HELD, { gasAtomic: CENT, route: SWAP, fresh: true }],
    ["DAI while Main burns from another portal", HELD, {}, DEMO_PORTAL],
  ] as const)("is refused for %s", async (_case, credential, over, portal?: Address) => {
    const { session, send, asked, outcome } = wallet({ credential })
    const { chain } = session.page
    if (portal) {
      const tuple = await chain.oxideTuple.read()
      assignReads(chain, { oxideTuple: () => ({ ...tuple, portal }) })
    }
    await expect(send(planOf(PUBLISHED + 1n, over))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
    })
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
  })

  it.each([
    ["credential", { credential: unread }, {}],
    ["deployment", {}, { oxideDeployment: unread }],
  ])(
    "is refused over the published limit while the %s cannot be read",
    async (_case, given, reads) => {
      const { session, send, asked, outcome } = wallet(given)
      assignReads(session.page.chain, reads)
      await expect(send(planOf(PUBLISHED + 1n))).rejects.toMatchObject({
        code: "withdraw.overPublicLimit",
        data: { limit: LIMIT_USD },
      })
      expect(asked).toEqual([])
      expect(await outcome()).toEqual(NOTHING)
    },
  )

  it.each([
    ["over all that one transaction carries", {}, planOf(CARRIED + 1n)],
    ["over that, to a fresh address", {}, planOf(CARRIED + 1n, FRESH)],
    ["over one message on a policy that budgets each call", PER_CALL, planOf(NETWORK_MAX + 1n)],
  ])("is refused %s, whatever the credential allows", async (_case, given, plan) => {
    const { send, asked, outcome } = wallet(given)
    await expect(send(plan)).rejects.toMatchObject({ code: "withdraw.overNetworkMax" })
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
  })

  it("stops at its tier's limit when one transaction carries more", async () => {
    const tier = 2n * NETWORK_MAX + CENT
    const { session, send, outcome } = wallet()
    assignReads(session.page.chain, { oxideDeployment: () => tierAt(tier) })
    const plan = planOf(tier)
    await expect(send(planOf(tier + 1n))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
    })
    await send(plan)
    expectAsReviewed(await outcome(), plan)
  })

  it("keeps the published limit, no lower and no higher, for a tier under it", async () => {
    const { session, send, outcome } = wallet()
    assignReads(session.page.chain, { oxideDeployment: () => tierAt(PUBLISHED / 2n) })
    const plan = planOf(PUBLISHED)
    await send(plan)
    await expect(send(planOf(PUBLISHED + 1n))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
      data: { limit: LIMIT_USD },
    })
    expectAsReviewed(await outcome(), plan)
  })
})

describe("a withdrawal over the published limit while the credential's read is out", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
  afterEach(() => vi.useRealTimers())
  /** Longer than a send waits on the credential. */
  const A_WHILE = 5 * 60_000
  /** What note discovery can take on a populated account. */
  const DISCOVERY = 45_000
  const PLAN = planOf(PUBLISHED + 1n)

  it.each([
    ["one read never answers", 1],
    ["the read after it never answers either", 2],
  ])("is refused, then goes out on a later submit, when %s", async (_case, stuck) => {
    let reads = 0
    const { session, send, asked, outcome } = wallet({
      credential: () => (reads++ < stuck ? new Promise<never>(() => {}) : Promise.resolve(HELD)),
    })
    for (let submit = 0; submit < stuck; submit++) {
      const refused = expect(send(PLAN)).rejects.toMatchObject({
        code: "withdraw.overPublicLimit",
        data: { limit: LIMIT_USD },
      })
      await vi.advanceTimersByTimeAsync(A_WHILE)
      await refused
      expect(asked).toEqual([])
      expect(await outcome()).toEqual(NOTHING)
      expect(userFlowActive(session.page.prover.state.get())).toBe(false)
    }
    await send(PLAN)
    expectAsReviewed(await outcome(), PLAN)
  })

  it("goes out once a read as slow as note discovery lands", async () => {
    const { send, outcome } = wallet({
      credential: () => new Promise((resolve) => setTimeout(() => resolve(HELD), DISCOVERY)),
    })
    const sent = send(PLAN)
    await vi.advanceTimersByTimeAsync(DISCOVERY)
    await sent
    expectAsReviewed(await outcome(), PLAN)
  })
})

describe("an amount entered on the withdraw screen", () => {
  /** What bounds an account's withdrawal, beside what the harness opens it with. */
  type Bounds = Parameters<typeof wallet>[0] & { tier?: bigint; capacity?: number }
  const OFFER = {
    proverTip: 40n * CENT,
    standardEtaSeconds: 1800,
    tippedEtaSeconds: 480,
    worstSpeedupSeconds: 1320,
    measured: true,
  }

  const typedOn = (side: "from" | "to", atomic: bigint) => ({
    text: formatUnits(atomic, DEFAULT_DECIMALS),
    side,
    maxed: false,
  })
  const MAX = { text: "", side: "from", maxed: true } as const

  /** The review of `amount`, as the screen reads the account's page. */
  async function review(
    { session }: ReturnType<typeof wallet>,
    amount: WithdrawState["amount"],
    capacity = CAPACITY,
  ) {
    const { chain } = session.page
    const executor = await chain.withdrawalExecutorAt(EXECUTOR).read()
    const swap = directQuote(
      { status: "ready", value: executor, refreshing: false },
      OFFER.proverTip,
      CARRIED,
    )
    return selectWithdrawQuote(
      {
        ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
        amount,
      },
      {
        l1ChainId: 1,
        l1Name: "Ethereum",
        routes: [],
        ethCoins: ["DAI"],
        gasOffered: false,
        contract: false,
        hasEth: false,
        fresh: false,
        cleared: true,
        offer: OFFER,
        speedLoading: false,
        swap,
        gasless: swap,
        bridge: { status: "idle" },
        executor,
      },
      {
        wallet: balancesOf({ main: 2n * CARRIED, readThisSession: true, known: true }).view.get(),
        txAmountCap: await chain.currentTxAmountCap.read(),
        capacity,
        verifiedCeiling: await withdrawVerifiedCeiling(session)!(true),
      },
    ).plan()
  }

  const paid = (count: bigint) => count * MESSAGE_FEE + OFFER.proverTip
  const UNEVEN = 3n * NETWORK_MAX - 2n * CENT
  it.each([
    ["From in one message", "from", PUBLISHED, PUBLISHED, PUBLISHED - paid(1n)],
    [
      "From in all that one transaction carries",
      "from",
      CARRIED,
      CARRIED,
      CARRIED - paid(BigInt(CAPACITY)),
    ],
    ["From in three that cannot be equal", "from", UNEVEN, UNEVEN, UNEVEN - paid(3n)],
    ["To in the two its fee takes", "to", NETWORK_MAX, NETWORK_MAX + paid(2n), NETWORK_MAX],
  ] as const)(
    "goes out and lands as its review showed: %s",
    async (_case, side, typed, debit, net) => {
      const account = wallet()
      const plan = await review(account, typedOn(side, typed))
      await account.send(plan!)
      const outcome = await account.outcome()
      expectAsReviewed(outcome, plan!)
      expect(outcome.stored).toEqual([{ gross: debit, net, mined: true }])
    },
  )

  it.each([
    ["the tier's limit", { tier: 3n * PUBLISHED }, 3n * PUBLISHED],
    ["all that one transaction carries, under the tier's limit", {}, CARRIED],
    ["one message, on a sponsor that carries one", { ...PER_CALL, capacity: 1 }, NETWORK_MAX],
    ["the published limit, with no credential", { credential: null }, PUBLISHED],
  ])("sends what MAX takes: %s", async (_case, { tier, capacity, ...given }: Bounds, most) => {
    const account = wallet(given)
    if (tier) assignReads(account.session.page.chain, { oxideDeployment: () => tierAt(tier) })
    const plan = await review(account, MAX, capacity)
    expect(plan?.burnAtomic).toBe(most)
    await account.send(plan!)
    expectAsReviewed(await account.outcome(), plan!)
  })
})
