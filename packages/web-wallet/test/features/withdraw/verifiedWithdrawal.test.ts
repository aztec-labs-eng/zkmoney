// @vitest-environment node
/** A verified account's withdrawal over the published limit, from its plan to its records. */
import { beforeEach, describe, expect, it } from "vitest"
import { parseUnits, type Address, type Hex } from "viem"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import { directQuote, withdrawalAmounts } from "@obsidion/front-core"
import type { ClaimFpcAllowance, HeldCredential } from "@obsidion/sdk"
import { withdrawalParts } from "@obsidion/wallet-features/limits/withdrawalParts"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import {
  selectWithdrawQuote,
  type WithdrawPlan,
} from "@obsidion/wallet-features/flows/withdraw/withdrawQuoteView"
import {
  openWithdrawFlow,
  sendPlan,
  withdrawFlowDeps,
  withdrawInitial,
  type WithdrawInputs,
  type WithdrawScreenSession,
} from "@obsidion/wallet-features/flows/withdraw/withdrawScreenFlow"
import { openHandOffFlow } from "@obsidion/wallet-features/flows/operations/handOffFlow"
import { withdrawVerifiedCeiling } from "@obsidion/wallet-features/flows/withdrawVerified"
import { formatPublicLimit } from "@obsidion/wallet-features/limits/publicLimitWords"
import {
  selectKeepOpenNotice,
  userPartOver,
  type KeepOpenNotice,
} from "@obsidion/wallet-features/operations/operations"
import { pageSessionDeps } from "../../../src/app/sessionDeps"
import { activeNamespace, switchSession } from "../../../src/session/session"
import { assignReads, fakeExecutors, fakeReads } from "../../support/fakeReads"
import { closeTestSession, defaultConfig, testCore, testPage } from "../../support/page"
import { answered } from "../../support/query"
import { openTestSession } from "../../support/session"
import { sendLikeTheWallet, type WalletSendOptions } from "../../support/submitBoundary"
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
/** What the executor keeps of each burn. */
const EXECUTOR_FEE = dai("1.15")
const EXECUTORS = fakeExecutors(PORTAL, EXECUTOR_FEE)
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
  // Ticks at each read, so records sort by the order they began.
  let now = Date.now()
  page.now = () => ++now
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

/** What a burn that never goes out throws, and a prompt the user closed. */
const UNPROVEN = new Error("no proof")
const DISMISSED = new DOMException("dismissed", "NotAllowedError")
/** What a signature the witness cannot carry throws. */
const UNSIGNED = new Error("client data too long")
const RAIL = { subscribed: true, maxTx: 100, refillPeriod: 86_400 }
interface Given {
  credential?: HeldCredential | null
  /** What the chain reads of the account's sponsored allowance. */
  allowance?: ClaimFpcAllowance
  /** Runs at each passkey prompt, counted from 1; a throw refuses it. */
  onPrompt?: (prompt: number) => void
  /** Runs once a prompt is answered, counted from 1; a throw rejects its signature. */
  onSigned?: (prompt: number) => void
  /** Runs at each sponsor read, with how many burns were asked for so far; a throw fails it. */
  onSponsor?: (burns: number) => void
  /** The burn that fails before it is sent, counted from 1. */
  fails?: number
  /** The burn that is sent and gets no receipt. */
  unanswered?: number
}

/** The open session of an account holding `credential`, whose burns each mine as they are asked. */
function wallet({
  credential = HELD,
  allowance = { ...RAIL, uses: 100 },
  onPrompt,
  onSigned,
  onSponsor,
  fails,
  unanswered,
}: Given = {}) {
  const user = AztecAddress.fromStringUnsafe(`0x${"0a".repeat(32)}`)
  /** The prompts and burns, in the order they came. */
  const asked: ("prompt" | "burn")[] = []
  const burns = () => asked.filter((step) => step === "burn").length
  const token = {
    fetchTokenInformation: async () => ({ symbol: "oxDAI", decimals: 18 }),
    prepareSponsoredExits: async (_to: unknown, amounts: readonly bigint[]) =>
      amounts.map(() => ({ intent: Fr.random() })),
    exitToL1PrivateSponsored: async (
      _to: unknown,
      amount: string,
      _sponsor: unknown,
      options: WalletSendOptions,
    ) => {
      asked.push("burn")
      const burn = burns()
      if (burn === fails) throw UNPROVEN
      await sendLikeTheWallet(options, txHash(burn), () => {})
      if (burn === unanswered) throw new Error("fetch failed")
      return { txHash: txHash(burn), blockNumber: 42, amount: BigInt(amount) }
    },
  }
  // Reports each prompt to the page, as the passkey signer does.
  const createAuthWit = async () => {
    const { signing } = session.page.prover
    asked.push("prompt")
    signing.start()
    try {
      onPrompt?.(asked.length)
    } catch (e) {
      signing.end(true)
      throw e
    }
    signing.end()
    onSigned?.(asked.length)
    return {}
  }
  const session = openTestSession({
    accountRecord: {},
    credential: answered(credential),
    wallet: {
      networkId: "0xnet",
      node: { getTxReceipt: async () => ({ status: "pending" }) },
      getChainInfo: async () => ({ chainId: new Fr(1), version: new Fr(1) }),
    },
    account: { getAddress: () => user, getAuthProvider: () => ({ createAuthWit }) },
    contractService: {},
    token,
    sponsors: {
      context: async () => {
        onSponsor?.(burns())
        return { fpcAddress: user, policy: {} } as never
      },
    },
  })
  const screener = { screen: async () => ({ compliant: true }) } as never
  const operations = () => session.operations.view.get().records
  return {
    session,
    asked,
    send: (plan: WithdrawPlan, onStage: (stage: WithdrawStage) => void = () => {}) =>
      sendPlan(
        session as WithdrawScreenSession,
        withdrawVerifiedCeiling(session),
        async () => allowance,
      )(plan, screener, onStage),
    /** The stored withdrawals in the order they began, each with its Operation's state. */
    withdrawals: async () =>
      [...(await session.withdrawals.all())]
        .sort((a, b) => a.startTime - b.startTime)
        .map((record) => ({
          ...record,
          operation: operations().find((op) => op.operationId === record.operationId)?.state,
        })),
    operations,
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
/** A plan that goes out in the parts the network's maximum gives. */
const inParts = (amount: string, over: Partial<WithdrawPlan> = {}) =>
  planOf(amount, { parts: withdrawalParts(dai(amount), NETWORK_MAX), ...over })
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
    const { send, asked, withdrawals } = wallet({ credential })
    await expect(send(planOf("5100", over))).rejects.toMatchObject({
      code: "withdraw.overPublicLimit",
    })
    expect(asked).toEqual([])
    expect(await withdrawals()).toEqual([])
  })

  it.each([false, true])(
    "is refused over the network's maximum, whatever the credential allows (fresh address: %s)",
    async (fresh) => {
      const { send, asked } = wallet()
      const run = send(planOf("5167", { fresh }))
      await expect(run).rejects.toMatchObject({ code: "withdraw.overNetworkMax" })
      expect(asked).toEqual([])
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

describe("a withdrawal in parts", () => {
  const PART = dai("5000").toString()

  it("sends each part as its own withdrawal and Operation, under one signature", async () => {
    const { send, asked, withdrawals, operations } = wallet()
    const first = await send(inParts("20000", { fresh: true }))
    const stored = await withdrawals()
    expect(stored).toMatchObject(
      [1, 2, 3, 4].map((n) => ({
        phase: "l2_mined",
        rawAmount: PART,
        l2TxHash: txHash(n),
        operation: "settled",
      })),
    )
    expect(first.localId).toBe(stored[0]!.localId)
    expect(operations()).toHaveLength(4)
    expect(asked).toEqual(["prompt", "burn", "burn", "burn", "burn"])
  })

  it("asks for every signature before the first burn", async () => {
    const { send, asked } = wallet()
    await send(inParts("25000"))
    expect(asked).toEqual(["prompt", "prompt", ...Array(5).fill("burn")])
  })

  it("stops at a part that fails, and leaves the one before on its way", async () => {
    const { send, withdrawals, operations, session } = wallet({ fails: 2 })
    await expect(send(inParts("20000"))).rejects.toBe(UNPROVEN)
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined", l2TxHash: txHash(1), operation: "settled" },
      { phase: "failed", rawAmount: PART, operation: "failed" },
    ])
    expect(operations()).toHaveLength(2)
    expect(session.operations.live.get().size).toBe(0)
  })

  it("stops at a part left to the chain, which stays pending", async () => {
    const { send, withdrawals, operations, session } = wallet({ unanswered: 2 })
    await send(inParts("20000"))
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined", operation: "settled" },
      { phase: "submitting", l2TxHash: txHash(2), operation: "sent" },
    ])
    expect(operations()).toHaveLength(2)
    expect(session.operations.live.get().size).toBe(0)
  })

  it("records a part whose sponsor cannot be read as a failed withdrawal", async () => {
    const onSponsor = (burns: number) => {
      if (burns === 2) throw new WalletError("sponsorship.paused")
    }
    const { send, withdrawals } = wallet({ onSponsor })
    await expect(send(inParts("20000"))).rejects.toMatchObject({ code: "sponsorship.paused" })
    expect(await withdrawals()).toMatchObject([
      { phase: "l2_mined" },
      { phase: "l2_mined" },
      { phase: "failed", rawAmount: PART, failure: { code: "sponsorship.paused" } },
    ])
  })

  it("keeps the keep-open notice up between two proofs", async () => {
    let between: KeepOpenNotice | undefined
    const { send, session } = wallet({
      onSponsor: (burns) => {
        if (burns !== 1) return
        const { operations, page } = session
        const { records } = operations.view.get()
        if (userPartOver(records, operations.live.get(), page.prover.progress.get().signing))
          between = selectKeepOpenNotice(
            operations.tabBound.get(),
            records,
            undefined,
            page.now(),
          ).notice
      },
    })
    await send(inParts("10000"))
    expect(between).toMatchObject({ line: "keep", operation: { state: "local" } })
  })

  it("leaves nothing behind a closed passkey prompt", async () => {
    const onPrompt = () => {
      throw DISMISSED
    }
    const { send, asked, withdrawals, operations } = wallet({ onPrompt })
    await expect(send(inParts("20000"))).rejects.toBe(DISMISSED)
    expect(asked).toEqual(["prompt"])
    expect(await withdrawals()).toEqual([])
    expect(operations()).toEqual([])
  })

  it.each([
    ["without a credential", { credential: null }, inParts("10000"), "withdraw.overPublicLimit"],
    ["over the tier's limit", {}, inParts("50001"), "withdraw.overPublicLimit"],
    [
      "whose parts do not cover their own fee",
      {},
      inParts("10000", {
        route: {
          kind: "direct",
          quote: { relayerTip: 0n, amountOut: 0n, decimals: 18, floorAtomic: dai("5000") },
        },
      }),
      "withdraw.bridgeBelowFloor",
    ],
    [
      "in more parts than the network's maximum gives",
      {},
      planOf("20000", { parts: withdrawalParts(dai("20000"), dai("4900")) }),
      "withdraw.overNetworkMax",
    ],
    [
      "in fewer parts than the network's maximum gives",
      {},
      planOf("20000", { parts: withdrawalParts(dai("20000"), dai("7000")) }),
      "withdraw.overNetworkMax",
    ],
    [
      "on a used-up allowance that never renews",
      { allowance: { ...RAIL, refillPeriod: 0, uses: 0 } },
      inParts("20000"),
      "sponsorship.allowanceExhausted",
    ],
  ] as const)("is refused %s, before any signature", async (_case, given, plan, code) => {
    const { send, asked, operations } = wallet(given)
    await expect(send(plan)).rejects.toMatchObject({ code })
    expect(asked).toEqual([])
    expect(operations()).toEqual([])
  })

  it.each([
    ["none left that may renew", 0],
    ["fewer uses left than it has parts", 3],
  ])("goes ahead on an allowance with %s", async (_case, uses) => {
    const { send, withdrawals } = wallet({ allowance: { ...RAIL, uses } })
    await send(inParts("20000"))
    expect(await withdrawals()).toHaveLength(4)
  })
})

describe("an amount typed on the withdraw screen", () => {
  /** Faster's tip: with it, the executor's fee and the relayer's tip, each burn pays 1.65 DAI. */
  const offer = {
    proverTip: dai("0.4"),
    standardEtaSeconds: 1800,
    tippedEtaSeconds: 480,
    worstSpeedupSeconds: 1320,
    measured: true,
  }

  /** The plan the review shows for `text` of DAI typed on `side`, at the limits the gate reads. */
  async function planTyped(
    { session }: ReturnType<typeof wallet>,
    text: string,
    side: "from" | "to",
  ) {
    const executor = { status: "ready", value: { fee: EXECUTOR_FEE }, refreshing: false } as const
    const swap = directQuote(executor, offer.proverTip, dai(text))
    const { plan } = selectWithdrawQuote(
      {
        ...withdrawInitial({ recipient: RECIPIENT, atAmount: true }, 1),
        amount: { text, side, maxed: false },
      },
      {
        l1ChainId: 1,
        l1Name: "Ethereum",
        routes: [],
        ethCoins: ["DAI"],
        gasOffered: true,
        contract: false,
        hasEth: false,
        fresh: true,
        cleared: true,
        offer,
        speedLoading: false,
        swap,
        gasless: swap,
        bridge: { status: "idle" },
      },
      {
        wallet: {
          main: { atomic: dai("60000") },
          readThisSession: true,
          known: true,
          syncing: false,
          progress: null,
          readAt: undefined,
          token: null,
          anchor: undefined,
        },
        txAmountCap: await session.page.chain.currentTxAmountCap.read(),
        verifiedCeiling: await withdrawVerifiedCeiling(session)!(true),
      },
    )
    return plan()!
  }

  it.each([
    { typed: "20000", side: "from", parts: 4, burned: "20000", landed: "19993.4" },
    // Three parts, one of them a base unit larger.
    { typed: "12000.01", side: "from", parts: 3, burned: "12000.01", landed: "11995.06" },
    { typed: "10000", side: "to", parts: 2, burned: "10003.3", landed: "10000" },
  ] as const)(
    "burns and lands what its review showed ($typed DAI typed in $side)",
    async ({ typed, side, parts, burned, landed }) => {
      const account = wallet()
      const plan = await planTyped(account, typed, side)
      expect(plan).toMatchObject({ burnAtomic: dai(burned), receivedAtomic: dai(landed) })
      await account.send(plan)
      const sent = (await account.withdrawals()).map(withdrawalAmounts)
      expect(sent).toHaveLength(parts)
      expect(sent.reduce((sum, part) => sum + part.grossAtomic, 0n)).toBe(dai(burned))
      expect(sent.reduce((sum, part) => sum + part.netAtomic, 0n)).toBe(dai(landed))
    },
  )
})

describe("the sheet of a withdrawal in parts", () => {
  /**
   * Submits `plan` from the review, with the hand-off the status step shows. `given` takes the
   * sheet's close, for a user who closes it on the way.
   */
  async function submit(plan: WithdrawPlan, given: (close: () => void) => Given = () => ({})) {
    const close = () => {
      if (!flow.state.get().closed) flow.close()
    }
    const { session, send, ...rest } = wallet(given(close))
    /** What had been asked for at each close. */
    const closes: string[][] = []
    const handOff = openHandOffFlow(() => ({
      session,
      onLeave: () => {},
      onBeat: flow.beat,
      until: "prepared",
    }))
    const inputs = {
      view: { plan: () => plan },
      network: "Ethereum",
      outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
      handOff: { current: { beat: "preparing", leave: handOff.leave } },
      onClose: () => void closes.push([...rest.asked]),
    } as unknown as WithdrawInputs
    const deps = {
      ...withdrawFlowDeps(session as WithdrawScreenSession, withdrawInitial({}, 1)),
      send: (burning: WithdrawPlan, _screener: unknown, onStage: (stage: WithdrawStage) => void) =>
        send(burning, onStage),
      auth: { beginSigning: () => new AbortController(), endSigning() {} },
    }
    const flow = openWithdrawFlow(deps, () => inputs)
    const shown = new AbortController()
    handOff.start(shown.signal)
    await flow.submit()
    shown.abort()
    return { ...rest, closes, state: flow.state.get() }
  }

  it.each([
    ["10000", 1],
    ["45000", 3],
  ])("closes as its first part proves (%s DAI, prompts: %i)", async (amount, prompts) => {
    const { closes } = await submit(inParts(amount))
    expect(closes).toEqual([Array(prompts).fill("prompt")])
  })

  const throwAt = (at: number, error: Error) => (prompt: number) => {
    if (prompt === at) throw error
  }
  it.each([
    ["a later prompt", { onPrompt: throwAt(2, new WalletError("timeout")) }, 2, "timeout"],
    ["the last signature, its prompt answered", { onSigned: throwAt(3, UNSIGNED) }, 3, "unknown"],
  ])("stays to show the failure of %s, with nothing sent", async (_case, given, prompts, code) => {
    const sheet = await submit(inParts("45000"), () => given)
    expect(sheet.closes).toEqual([])
    expect(sheet.state).toMatchObject({ closed: false, failure: code })
    expect(sheet.asked).toEqual(Array(prompts).fill("prompt"))
    expect(await sheet.withdrawals()).toEqual([])
    expect(sheet.operations()).toEqual([])
  })

  it.each<[string, string, (close: () => void) => Given, string[]]>([
    ["while it is built", "20000", (onSponsor) => ({ onSponsor }), []],
    ["at a prompt before the last", "45000", (onPrompt) => ({ onPrompt }), ["prompt"]],
    ["after the last prompt", "20000", (onSigned) => ({ onSigned }), ["prompt"]],
  ])("sends nothing once the user closes it %s", async (_case, amount, given, asked) => {
    const sheet = await submit(inParts(amount), given)
    expect(sheet.closes).toEqual([asked])
    expect(sheet.asked).toEqual(asked)
    expect(await sheet.withdrawals()).toEqual([])
    expect(sheet.operations()).toEqual([])
  })
})
