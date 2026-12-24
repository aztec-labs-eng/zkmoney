// @vitest-environment node
/** What a verified account's withdrawal over the published limit does, from its plan to its end. */
import { beforeEach, describe, expect, it } from "vitest"
import { DEFAULT_DECIMALS, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { stablecoinPayoutDecimals } from "@obsidion/sdk"
import { CENT, type WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { withdrawalParts } from "@obsidion/wallet-features/limits/withdrawalParts"
import { assignReads } from "../../support/fakeReads"
import { closeTestSession } from "../../support/page"
import { LIMIT } from "../../support/publicLimit"
import { tierAt } from "../../support/verifiedDeployment"
import {
  ALLOWANCE,
  DISMISSED,
  EXECUTOR_FEE,
  HELD,
  MESSAGE_FEE,
  NETWORK_MAX,
  NOTHING,
  PUBLISHED,
  TIER,
  UNSIGNED,
  openVerifiedPage,
  planInMessages,
  planOf,
  submitOnSheet,
  throwAt,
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
    ["one unit over it", false, NETWORK_MAX + 1n],
    ["one unit over it", true, NETWORK_MAX + 1n],
    ["the whole tier", false, TIER],
    ["the whole tier", true, TIER],
  ])(
    "is refused as a single message over the network's maximum, whatever the credential allows: %s (fresh address: %s)",
    async (_case, fresh, debit) => {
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

describe("a withdrawal over the network's maximum", () => {
  it.each([
    ["one unit over it", planInMessages(2, NETWORK_MAX + 1n)],
    [
      "a total that divides evenly, to a fresh address",
      planInMessages(4, undefined, { fresh: true }),
    ],
    ["a total that does not divide evenly", planInMessages(3, 3n * NETWORK_MAX - 2n * CENT)],
    ["five messages", planInMessages(5)],
  ])("goes out whole, in messages that each fit: %s", async (_case, plan) => {
    const { send, outcome } = wallet()
    await send(plan)
    expectAsReviewed(await outcome(), plan)
  })

  it.each([
    ["may have renewed since its last use", 0],
    ["has a use left", 1],
  ])("goes out whole on a sponsored allowance that %s", async (_case, uses) => {
    const { send, outcome } = wallet({ allowance: { ...ALLOWANCE, uses } })
    const plan = planInMessages(4)
    await send(plan)
    expectAsReviewed(await outcome(), plan)
  })

  /** The plan of `debit`, split into messages of at most `most`. */
  const splitAt = (most: bigint, debit = 4n * NETWORK_MAX) =>
    planOf(debit, { parts: withdrawalParts(debit, most) })
  const ALL_FEE = {
    kind: "direct",
    quote: { relayerTip: 0n, amountOut: 0n, decimals: DEFAULT_DECIMALS, floorAtomic: NETWORK_MAX },
  } as const
  const USED_UP = { ...ALLOWANCE, uses: 0, refillPeriod: 0 }
  it.each([
    ["without a credential", { credential: null }, planInMessages(2), "withdraw.overPublicLimit"],
    ["over the tier's limit", {}, splitAt(NETWORK_MAX, TIER + 1n), "withdraw.overPublicLimit"],
    [
      "when its messages do not cover their own fee",
      {},
      { ...splitAt(NETWORK_MAX), route: ALL_FEE },
      "withdraw.bridgeBelowFloor",
    ],
    ["in too many messages", {}, splitAt(NETWORK_MAX - CENT), "withdraw.overNetworkMax"],
    ["in too few messages", {}, splitAt(2n * NETWORK_MAX), "withdraw.overNetworkMax"],
    [
      "on a used-up allowance that never renews",
      { allowance: USED_UP },
      planInMessages(4),
      "sponsorship.allowanceExhausted",
    ],
  ] as const)("is refused %s, before any signature", async (_case, given, plan, code) => {
    const { send, asked, outcome } = wallet(given)
    await expect(send(plan)).rejects.toMatchObject({ code })
    expect(asked).toEqual([])
    expect(await outcome()).toEqual(NOTHING)
  })

  it.each([
    ["the user closes the first prompt", { onPrompt: throwAt(1, DISMISSED) }, DISMISSED],
    ["the first signature is rejected", { onSigned: throwAt(1, UNSIGNED) }, UNSIGNED],
  ])("sends nothing and leaves nothing behind when %s", async (_case, given, error) => {
    const { send, outcome } = wallet(given)
    await expect(send(planInMessages(4))).rejects.toBe(error)
    expect(await outcome()).toEqual(NOTHING)
  })

  it("keeps its sheet up to say why its first signature was rejected", async () => {
    const sheet = await submitOnSheet(planInMessages(4), () => ({ onSigned: throwAt(1, UNSIGNED) }))
    expect(sheet.state).toMatchObject({ closed: false, failure: "unknown" })
    expect(await sheet.outcome()).toEqual(NOTHING)
  })

  it("sends nothing once the user closes its sheet while it is built", async () => {
    const sheet = await submitOnSheet(planInMessages(4), (onSponsor) => ({ onSponsor }))
    expect(sheet.closes).toHaveLength(1)
    expect(sheet.asked).toEqual([])
    expect(await sheet.outcome()).toEqual(NOTHING)
  })
})
