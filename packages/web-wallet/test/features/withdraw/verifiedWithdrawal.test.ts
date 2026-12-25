// @vitest-environment node
/** What a verified account's withdrawal over the published limit does, from its plan to its end. */
import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { CENT } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_PORTAL } from "../../../src/dev/fakeL1Rpc"
import { assignReads } from "../../support/fakeReads"
import { testSession } from "../../support/operations"
import { closeTestSession } from "../../support/page"
import { LIMIT, LIMIT_USD } from "../../support/publicLimit"
import { tierAt } from "../../support/verifiedDeployment"
import {
  CAPACITY,
  HELD,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  PER_CALL_POLICY,
  PUBLISHED,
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
    ["one unit over the published limit", planOf(PUBLISHED + 1n)],
    ["one unit over it, to a fresh address", planOf(PUBLISHED + 1n, FRESH)],
    ["the network's maximum", planOf(NETWORK_MAX)],
    ["one unit over that", planOf(NETWORK_MAX + 1n)],
    ["an amount its messages do not share evenly", planOf(3n * NETWORK_MAX - 2n * CENT)],
    ["all that one transaction carries", planOf(CARRIED)],
    ["all that one carries, to a fresh address", planOf(CARRIED, FRESH)],
    ["all that one carries, at Standard", planOf(CARRIED, {}, 0n)],
  ])("goes out whole for a verified account's DAI: %s", async (_case, plan) => {
    const { send, outcome } = wallet()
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

  it("goes out as one message on a policy that budgets each call", async () => {
    const { send, outcome } = wallet(PER_CALL)
    const plan = planOf(NETWORK_MAX)
    await send(plan)
    expectAsReviewed(await outcome(), plan)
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
