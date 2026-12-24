// @vitest-environment node
/** What a verified account's withdrawal over the published limit does, from its plan to its end. */
import { beforeEach, describe, expect, it } from "vitest"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { CENT, type WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import { LIMIT } from "../../support/publicLimit"
import { tierAt } from "../../support/verifiedDeployment"
import {
  EXECUTOR_FEE,
  HELD,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  PUBLISHED,
  TIER,
  openVerifiedPage,
  planOf,
  wallet,
  type Outcome,
} from "../../support/verifiedWithdrawal"

beforeEach(openVerifiedPage)
afterEach(closeTestSession)

/** The whole of `plan` went to its recipient, each message within the maximum, for its fees. */
function expectAsReviewed(
  { messages, total, largest, stored, unsettled }: Outcome,
  plan: WithdrawPlan,
) {
  const { recipient, proverTip } = plan
  const sent = BigInt(messages.length)
  for (const message of messages) expect(message).toMatchObject({ recipient, proverTip })
  expect(new Set(messages).size).toBe(messages.length)
  expect(total).toBe(plan.burnAtomic)
  expect(largest).toBeLessThanOrEqual(NETWORK_MAX)
  expect(stored).toEqual({
    gross: plan.burnAtomic,
    fee: sent * EXECUTOR_FEE,
    tips: sent * (WITHDRAW_RELAYER_TIP + proverTip),
    net: plan.receivedAtomic,
    mined: true,
  })
  expect(unsettled).toBe(false)
}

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
    ["one unit over the published limit", PUBLISHED + 1n, false],
    ["one unit over the published limit", PUBLISHED + 1n, true],
    ["the network's maximum", NETWORK_MAX, false],
    ["the network's maximum", NETWORK_MAX, true],
  ])(
    "goes out whole for a verified account's DAI: %s (fresh address: %s)",
    async (_case, debit, fresh) => {
      const { send, outcome } = wallet()
      const plan = planOf(debit, { fresh })
      await send(plan)
      expectAsReviewed(await outcome(), plan)
    },
  )

  it.each([
    ["DAI without a credential", null, {}],
    ["DAI to a fresh address without a credential", null, { fresh: true }],
    ["a USDC payout", HELD, { coin: "USDC", route: SWAP }],
    ["a USDC payout to a fresh address", HELD, { coin: "USDC", route: SWAP, fresh: true }],
    ["DAI with a gas share", HELD, { gasAtomic: CENT, route: SWAP, fresh: true }],
  ] as const)("is refused for %s", async (_case, credential, over) => {
    const { send, asked, outcome } = wallet({ credential })
    await expect(send(planOf(PUBLISHED + 1n, over))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
    })
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
  })

  it.each([
    ["one unit over it", NETWORK_MAX + 1n, false],
    ["one unit over it", NETWORK_MAX + 1n, true],
    ["the whole tier", TIER, false],
    ["the whole tier", TIER, true],
  ])(
    "is refused as a single message over the network's maximum, whatever the credential allows: %s (fresh address: %s)",
    async (_case, debit, fresh) => {
      const { send, asked, outcome } = wallet()
      await expect(send(planOf(debit, { fresh }))).rejects.toMatchObject({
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
      data: { limit: formatPublicLimit() },
    })
    expectAsReviewed(await outcome(), plan)
  })
})
