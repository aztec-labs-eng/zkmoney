// @vitest-environment node
/** What a verified account's withdrawal over the published limit does, from its plan to its end. */
import { beforeEach, describe, expect, it } from "vitest"
import type { Address } from "viem"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { CENT, type WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { DEMO_PORTAL } from "../../../src/dev/fakeL1Rpc"
import { assignReads } from "../../support/fakeReads"
import { testSession } from "../../support/operations"
import { closeTestSession } from "../../support/page"
import { LIMIT, LIMIT_USD } from "../../support/publicLimit"
import { tierAt } from "../../support/verifiedDeployment"
import {
  HELD,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  PUBLISHED,
  openVerifiedPage,
  planOf,
  wallet,
  type Outcome,
} from "../../support/verifiedWithdrawal"

beforeEach(openVerifiedPage)
afterEach(closeTestSession)

/** The whole of `plan` went to its recipient as one message of one withdrawal. */
function expectAsReviewed(outcome: Outcome, plan: WithdrawPlan) {
  const { recipient, proverTip, burnAtomic, receivedAtomic } = plan
  expect(outcome).toEqual({
    messages: [{ recipient, debit: burnAtomic, proverTip }],
    stored: [{ gross: burnAtomic, net: receivedAtomic, mined: true }],
    unsettled: false,
  })
}

const unread = async () => {
  throw new Error("node down")
}
/** A credential that ends this second, by the page's clock. */
const ended = async () => ({ validUntil: Math.floor(testSession().page.now() / 1000) })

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
    ["one unit over the published limit", false, PUBLISHED + 1n],
    ["one unit over the published limit", true, PUBLISHED + 1n],
    ["the network's maximum", false, NETWORK_MAX],
    ["the network's maximum", true, NETWORK_MAX],
  ])(
    "goes out whole for a verified account's DAI: %s (fresh address: %s)",
    async (_case, fresh, debit) => {
      const { send, outcome } = wallet()
      const plan = planOf(debit, { fresh })
      await send(plan)
      expectAsReviewed(await outcome(), plan)
    },
  )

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

  it.each([false, true])(
    "is refused as a single message over the network's maximum, whatever the credential allows (fresh address: %s)",
    async (fresh) => {
      const { send, asked, outcome } = wallet()
      await expect(send(planOf(NETWORK_MAX + 1n, { fresh }))).rejects.toMatchObject({
        code: "withdraw.overNetworkMax",
      })
      expect(asked).toEqual([])
      expect(await outcome()).toEqual(NOTHING)
    },
  )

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
