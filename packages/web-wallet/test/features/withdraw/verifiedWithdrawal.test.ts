/** A verified account's withdrawal over the published limit, from its plan to its records. */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { HeldCredential } from "@obsidion/sdk"
import type { WithdrawPlan } from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  sendPlan,
  type WithdrawScreenSession,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import { withdrawVerifiedCeiling } from "@obsidion/wallet-features/flows/withdrawVerified"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { assignReads, fakeExecutors, fakeReads } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, testCore, testPage } from "../../support/page"
import { answered } from "../../support/query"
import { openTestSession } from "../../support/session"
import {
  VERIFIED_DEPLOYMENT,
  VERIFIED_PROFILE,
  VERIFIED_ROUTES,
  VERIFIED_TOKEN,
} from "../../support/verifiedDeployment"

const dai = (amount: string) => parseUnits(amount, 18)
const NETWORK_MAX = dai("5166")
const RECIPIENT = `0x${"dd".repeat(20)}` as Address
const PORTAL = VERIFIED_ROUTES.bridge.portal
const EXECUTORS = fakeExecutors(PORTAL)
const TUPLE = {
  ...EXECUTORS.tuple,
  accountFactory: `0x${"af".repeat(20)}`,
  portal: PORTAL,
  token: VERIFIED_TOKEN,
  l2Token: VERIFIED_ROUTES.bridge.l2Token,
}
/** The passkey secret, and the Oxide account the factory predicts from it. */
const SECRET = { toString: () => `0x${"11".repeat(32)}` }
const OXIDE_ACCOUNT = `0x${"ac".repeat(20)}`
const HELD: HeldCredential = { validUntil: Math.floor(Date.now() / 1000) + 365 * 86_400 }
/** The verified deployment with its tier's limit at `limit`. */
const tierAt = (limit: bigint) => {
  const { deployment } = VERIFIED_DEPLOYMENT
  const bridges = deployment.bridges.map((bridge) => {
    const { verification } = bridge.tuple
    const tiers = verification?.tiers.map((tier) => ({ ...tier, depositLimit: `${limit}` }))
    return { ...bridge, tuple: { ...bridge.tuple, verification: { ...verification, tiers } } }
  })
  return { ...VERIFIED_DEPLOYMENT, deployment: { ...deployment, bridges } }
}
const txHash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex

beforeEach(() => {
  const page = testPage(
    { getSecretKey: async () => SECRET },
    {
      ...defaultConfig,
      features: { ...defaultConfig.features, verifiedDeposits: VERIFIED_PROFILE },
    },
  )
  Object.assign(
    page.chain,
    fakeReads({
      oxideTuple: () => TUPLE,
      oxideDeployment: () => VERIFIED_DEPLOYMENT,
      currentTxAmountCap: () => NETWORK_MAX,
      withdrawalExecutorAt: EXECUTORS.withdrawalExecutorAt,
      tokenMetadata: () => ({ symbol: "DAI", decimals: 18 }),
      l1Client: () => ({ readContract: async () => OXIDE_ACCOUNT }),
    }),
  )
  void switchSession(activeNamespace(testCore().device), pageSessionDeps(page))
})
afterEach(closeTestSession)

/** The open session of an account holding `credential`, whose burns each mine as they are asked. */
function wallet({ credential = HELD }: { credential?: HeldCredential | null } = {}) {
  const user = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
  const burn = vi.fn(async (_to: unknown, amount: string) => ({
    txHash: txHash(burn.mock.calls.length),
    blockNumber: 42,
    amount: BigInt(amount),
  }))
  const token = {
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
    exitToL1PrivateSponsored: burn,
  }
  const session = openTestSession({
    accountRecord: {},
    credential: answered(credential),
    wallet: { networkId: "0xnet", node: {} },
    account: { getAddress: () => user },
    contractService: {},
    token,
    sponsors: { context: async () => ({ fpcAddress: user, policy: {} } as never) },
  })
  const screener = { screen: async () => ({ compliant: true }) }
  return {
    session,
    burn,
    send: (plan: WithdrawPlan) =>
      sendPlan(session as WithdrawScreenSession, withdrawVerifiedCeiling(session))(
        plan,
        screener as never,
        () => {},
      ),
    /** What each stored withdrawal burns, in the order they began. */
    withdrawals: async () =>
      [...(await session.withdrawals.all())].sort((a, b) => a.startTime - b.startTime),
  }
}

/** A plan that lands `amount` of DAI on Ethereum, `over` in place. */
const planOf = (amount: string, over: Partial<WithdrawPlan> = {}): WithdrawPlan => ({
  recipient: RECIPIENT,
  chainId: 1,
  coin: "DAI",
  amountAtomic: dai(amount),
  gasAtomic: 0n,
  burnAtomic: dai(amount),
  receivedAtomic: dai(amount) - dai("1"),
  receivedDecimals: 18,
  speed: "standard",
  proverTip: 0n,
  route: {
    kind: "direct",
    quote: {
      relayerTip: 0n,
      amountOut: dai(amount) - dai("1"),
      decimals: 18,
      floorAtomic: dai("1"),
    },
  },
  fresh: false,
  ...over,
})
const SWAP = {
  kind: "swap",
  quote: { relayerTip: 0n, amountOut: 5_000_000_000n, decimals: 6, floorAtomic: dai("1") },
} as const

describe("one withdrawal over the published limit", () => {
  it.each([false, true])(
    "goes out whole for a verified account's DAI (fresh address: %s)",
    async (fresh) => {
      const { send, withdrawals } = wallet()
      await send(planOf("5100", { fresh }))
      expect(await withdrawals()).toMatchObject([
        { phase: "l2_mined", rawAmount: dai("5100").toString() },
      ])
    },
  )

  it.each([
    ["DAI without a credential", null, {}],
    ["DAI to a fresh address without a credential", null, { fresh: true }],
    ["a USDC payout", HELD, { coin: "USDC", route: SWAP }],
    ["a USDC payout to a fresh address", HELD, { coin: "USDC", route: SWAP, fresh: true }],
    ["DAI with a gas share", HELD, { gasAtomic: dai("5"), route: SWAP, fresh: true }],
  ] as const)("is refused for %s", async (_case, credential, over) => {
    const { send, burn, withdrawals } = wallet({ credential })
    await expect(send(planOf("5100", over))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
    })
    expect(burn).not.toHaveBeenCalled()
    expect(await withdrawals()).toEqual([])
  })

  it.each([false, true])(
    "is refused over the network's maximum, whatever the credential allows (fresh address: %s)",
    async (fresh) => {
      const { send, burn } = wallet()
      const run = send({ ...planOf("5167"), fresh })
      await expect(run).rejects.toMatchObject({ code: "withdraw.overNetworkMax" })
      expect(burn).not.toHaveBeenCalled()
    },
  )

  it("keeps the published limit for an account whose tier is under it", async () => {
    const { session, send, withdrawals } = wallet()
    assignReads(session.page.chain, { oxideDeployment: () => tierAt(dai("1000")) })
    await send(planOf("2000"))
    await expect(send(planOf("5000.01"))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
      data: { limit: formatPublicLimit() },
    })
    expect(await withdrawals()).toMatchObject([{ rawAmount: dai("2000").toString() }])
  })
})
