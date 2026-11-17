/**
 * The withdraw flow over the bridge: the routes each network's profile offers, and the flow the app
 * moves with requests, as JSON both ways.
 */
import { parseServedFeatures, type Features } from "@obsidion/config-client"
import { createPace } from "@obsidion/core/cadence"
import { l1ChainIdForNetwork, Network, WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  createWithdrawals,
  errorWords,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  type AddressScreener,
  type SwapQuote,
  type WithdrawalRecord,
  type WithdrawPlan,
} from "@obsidion/front-core"
import { getAddress } from "viem"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createEngine, type OpenedAccount } from "../src/app/engine"
import { serve, type PageEntry } from "../src/app/serve"
import { passkeySigner } from "../src/app/signer"
import { withdrawFacts } from "../src/app/withdraw"
import type { EngineState, Sent, WithdrawFlowState } from "../src/protocol"
import { recipientsOf } from "./support/recipients"
import { quotesOf, speedOf } from "./support/withdrawQuotes"

const DAI = 10n ** 18n
const RECIPIENT = "0x00000000000000000000000000000000000000aa"
const BLOCKED = { code: "sanctioned", message: "This address is on a sanctions list" }
const ADDRESS = `0x${"1f".repeat(32)}`
const FACTORY = `0x${"fa".repeat(20)}`
const BASE = {
  chainId: 8453,
  name: "Base",
  etaMinutes: 2,
  rpcUrl: "https://mainnet.base.org",
  in: [{ symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }],
  out: [
    { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
    { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" },
  ],
  contracts: ["0x09aea4b2242abC8bb4BB78D537A67a245A7bEC64"],
}

/** A features document as the config service serves one. */
const featuresOf = (profileId: string, network: string, features: object): Features =>
  parseServedFeatures(
    { schemaVersion: "1", profileId, network, features },
    { expected: { profileId, network: network as never } },
  ).features

/** prod-v6's Across entry, with `chains` in place of its own. */
const prodWith = (chains: object[]) =>
  featuresOf("prod-v6", "mainnet", {
    across: {
      apiUrl: "https://app.across.to/api",
      multicallHandler: "0x0F7Ae28dE1C8532170AD4ee566B5801485c13a0E",
      spokePool: "0x5c7BCd6E7De5423a257D81B442095A1a6ced35C5",
      oxide: { exit: "fea-across-v6" },
      chains,
    },
  })
const PROD = prodWith([BASE])
/** staging-v6's document names no feature. */
const STAGING = featuresOf("staging-v6", "testnet", {})

const DEPLOYMENT: OxideDeployment = {
  label: "v6",
  rollupVersion: "1",
  bridges: [
    {
      id: "dai",
      underlying: "0x01",
      token: "0x01",
      portal: "0x02",
      l2Token: "0x03",
      tuple: {} as OxideDeployment["bridges"][number]["tuple"],
    },
  ],
  features: [
    {
      id: "fea-across-v6",
      project: "across",
      contracts: { acrossBridgeEscrowFactory: FACTORY },
      bridges: { dai: "dai" },
      variables: {},
    },
  ],
}

/** A deployment that names every contract a fresh-address withdrawal reads. */
const TUPLE = {
  bridgeId: "dai",
  l2Token: "0x03",
  portal: "0x02",
  swapEscrowFactoryV2: "0x04",
  operationExecutor: "0x05",
  accountFactory: "0x06",
  l2Broadcaster: "0x07",
  plainWithdrawalExecutor: "0x08",
} as unknown as OxideEnvTuple

const facts = (network: Network, features: Features, tuple = TUPLE) =>
  withdrawFacts({
    network,
    l1ChainId: l1ChainIdForNetwork(network),
    features,
    deployment: DEPLOYMENT,
    tuple,
    txAmountCap: 1_000_000n * DAI,
  })

const account = (
  read: OpenedAccount["readWithdrawFacts"],
  over: Partial<OpenedAccount> = {},
): OpenedAccount => ({
  address: ADDRESS,
  operations: createOperations({ db: openDatabase(memoryBackend()), now: Date.now }),
  milestones: createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 }),
  withdrawals: createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now }),
  withdrawalTasks: () => [],
  withdrawalTracker: { name: "withdrawalTracker" },
  readWithdrawFacts: read,
  withdrawQuotes: quotesOf(),
  withdrawSpeed: speedOf(),
  prompting: memoryStore(false).readonly,
  burnWithdrawal: () => Promise.reject(new Error("no withdrawal")),
  recipients: recipientsOf(),
  node: {} as never,
  activity: {
    scan: () => Promise.resolve(true),
    links: () => Promise.resolve(true),
    list: memoryStore({ items: [], complete: true }).readonly,
    transactions: memoryStore({ records: [], loaded: true, failed: false }).readonly,
  },
  contacts: {
    list: memoryStore({ all: [], recent: [], complete: true }).readonly,
    addContact: () => Promise.resolve("added"),
    renameContact: () => Promise.resolve(null),
    removeContact: () => Promise.resolve(null),
  },
  replayDeposits: () => Promise.resolve("stored"),
  balance: () => Promise.resolve({ atomic: 10_000n * DAI, symbol: "DAI", decimals: 18 }),
  findTag: ({ tag }) => Promise.resolve({ tag, payable: true }),
  send: () => Promise.reject(new Error("no payment")),
  createPaylink: () => Promise.reject(new Error("no payment")),
  createRequestLink: () => Promise.reject(new Error("no payment")),
  ...over,
})

let close: (() => void) | undefined
afterEach(() => {
  close?.()
  close = undefined
})

/** The engine signed in to `held`, with its states as the app hears them. */
async function signedIn(held: OpenedAccount, routes = true) {
  const pace = createPace()
  const visible = memoryStore(true)
  const now = Date.now
  const engine = createEngine({
    build: "test",
    network: "sandbox",
    threads: true,
    prover: "wasm",
    gate: createProver({ now }),
    boot: () =>
      Promise.resolve({
        store: "memory",
        rollupAddress: "0x01",
        identity: "l1",
        blockNumber: () => Promise.resolve(1),
        find: () => Promise.resolve({ stale: false, open: () => Promise.resolve(held) }),
        stop: () => Promise.resolve(),
      }),
    query: queries({ pace, visible, now }),
    runtime: { db: openDatabase(memoryBackend()), visible, pace, now, sinceLoad: () => 0 },
    removeData: () => Promise.resolve(),
    ceremony: undefined,
    createPasskey: () => Promise.reject(new Error("no passkey")),
    reload: () => {},
  })
  const states: EngineState[] = []
  const scope: { zkmEngine?: PageEntry } = {}
  const stop = serve(engine, scope, (state) => states.push(state))
  close = () => {
    stop()
    engine.close()
  }
  const request = async (method: string, params: unknown) =>
    JSON.parse(await scope.zkmEngine!.request(method, JSON.stringify(params))) as {
      ok: boolean
      value?: never
      failure?: { code: string; message?: string }
    }
  await vi.waitFor(() => expect(states.at(-1)?.wallet).toBe("ready"))
  expect((await request("signIn", {})).ok).toBe(true)
  const withdraw = () => states.at(-1)?.account?.withdraw
  if (routes) await vi.waitFor(() => expect(withdraw()).toBeDefined())
  return { request, withdraw, states }
}

describe("withdraw methods by network profile", () => {
  it.each([
    {
      profile: "mainnet, prod-v6",
      read: facts(Network.MAINNET, PROD),
      methods: { fresh: true, bridge: [{ chainId: 8453, name: "Base" }] },
      coins: ["DAI", "USDC", "USDT", "ETH"],
      onBase: { chainId: 8453, coins: ["USDC", "USDT"] },
    },
    {
      profile: "testnet, staging-v6",
      read: facts(Network.TESTNET, STAGING),
      methods: { fresh: false, bridge: [] },
      coins: ["DAI"],
      onBase: { chainId: l1ChainIdForNetwork(Network.TESTNET), coins: ["DAI"] },
    },
    {
      profile: "sandbox, no features document",
      read: facts(Network.SANDBOX, {}),
      methods: { fresh: true, bridge: [] },
      coins: ["DAI", "USDC", "USDT", "ETH"],
      onBase: {
        chainId: l1ChainIdForNetwork(Network.SANDBOX),
        coins: ["DAI", "USDC", "USDT", "ETH"],
      },
    },
  ])("$profile offers its own routes", async ({ read, methods, coins, onBase }) => {
    const page = await signedIn(account(() => Promise.resolve(read)))
    expect(page.withdraw()?.methods).toEqual(methods)
    const { value: opened } = await page.request("withdrawOpen", { entry: {} })
    const { flowId } = opened as unknown as { flowId: string }
    expect(page.withdraw()?.flow?.view.coins).toEqual(coins)
    const { value } = await page.request("withdrawEvent", {
      flowId,
      event: { type: "route", chainId: 8453, coin: "USDC" },
    })
    const flow = value as unknown as WithdrawFlowState
    expect({ chainId: flow.view.chainId, coins: flow.view.coins }).toEqual(onBase)
  })

  it.each([
    ["a deployment missing a fresh-address contract", { ...TUPLE, l2Broadcaster: " " }, false, 1],
    ["a bridge with no Across escrow factory", { ...TUPLE, bridgeId: undefined }, true, 0],
  ])("offers no route through %s", (_, tuple, fresh, chains) => {
    const read = facts(Network.MAINNET, PROD, tuple as unknown as OxideEnvTuple)
    expect({ fresh: read.fresh, chains: read.routes.length }).toEqual({ fresh, chains })
  })

  it("leaves out a chain Oxide delivers none of the features document's coins to", () => {
    const read = facts(
      Network.MAINNET,
      prodWith([BASE, { ...BASE, chainId: 4242, name: "Elsewhere" }]),
    )
    expect(read.routes.map((route) => route.chain.name)).toEqual(["Base"])
  })
})

describe("the withdraw flow over the bridge", () => {
  const sandbox = () => signedIn(account(() => Promise.resolve(facts(Network.SANDBOX, {}))))

  it("replies to each event with the flow the state then shows, amounts as decimal text", async () => {
    const page = await sandbox()
    const opened = await page.request("withdrawOpen", {
      entry: { recipient: RECIPIENT, name: "Ada", atAmount: true },
    })
    const { flowId } = opened.value as unknown as { flowId: string }
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.canMax).toBe(true))
    const typed = await page.request("withdrawEvent", {
      flowId,
      event: { type: "typed", text: "12.5", side: "from" },
    })
    expect(typed.value).toEqual(page.withdraw()?.flow)
    expect(typed.value).toMatchObject({
      step: "amount",
      recipient: { address: "0x00000000000000000000000000000000000000AA", name: "Ada" },
      amount: { text: "12.5", side: "from", maxed: false },
      view: {
        fundsAtomic: ((125n * DAI) / 10n).toString(),
        feeAtomic: WITHDRAW_RELAYER_TIP.toString(),
        receivedAtomic: ((125n * DAI) / 10n - WITHDRAW_RELAYER_TIP).toString(),
        overspent: false,
        valid: true,
      },
    })
    const over = await page.request("withdrawEvent", {
      flowId,
      event: { type: "typed", text: "6000", side: "from" },
    })
    expect((over.value as unknown as WithdrawFlowState).view.limit).toBe("public")
    const maxed = (await page.request("withdrawEvent", { flowId, event: { type: "max" } }))
      .value as unknown as WithdrawFlowState
    expect(maxed.view.fundsAtomic).toBe(maxed.view.maxAtomic)
    const gas = await page.request("withdrawEvent", {
      flowId,
      event: { type: "gas", atomic: DAI.toString() },
    })
    expect((gas.value as unknown as WithdrawFlowState).gasAtomic).toBe(DAI.toString())
  })

  it("raises the revision on each change to the flow, and only then", async () => {
    const page = await sandbox()
    const { flowId } = (await page.request("withdrawOpen", { entry: {} })).value as unknown as {
      flowId: string
    }
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.canMax).toBe(true))
    const read = page.withdraw()!.flow!.revision
    const typed = async (text: string) =>
      (
        (
          await page.request("withdrawEvent", {
            flowId,
            event: { type: "typed", text, side: "from" },
          })
        ).value as unknown as WithdrawFlowState
      ).revision
    const first = await typed("12.5")
    const same = await typed("12.5")
    const other = await typed("13")
    expect({
      first: first - read,
      same: same - first,
      other: other - same,
      posted: page.withdraw()?.flow?.revision,
    }).toEqual({ first: 1, same: 0, other: 1, posted: other })
  })

  it("moves through the steps and back", async () => {
    const page = await sandbox()
    const { flowId } = (await page.request("withdrawOpen", { entry: {} })).value as unknown as {
      flowId: string
    }
    const move = async (event: object) =>
      (
        (await page.request("withdrawEvent", { flowId, event }))
          .value as unknown as WithdrawFlowState
      ).history
    expect(await move({ type: "choose", recipient: RECIPIENT, then: "amount" })).toEqual([
      "address",
      "amount",
    ])
    expect(await move({ type: "go", step: "gas" })).toEqual(["address", "amount", "gas"])
    expect(await move({ type: "back" })).toEqual(["address", "amount"])
  })

  it("closes a flow, and opens one in place of another", async () => {
    const page = await sandbox()
    const first = (await page.request("withdrawOpen", { entry: {} })).value as unknown as {
      flowId: string
    }
    const second = (await page.request("withdrawOpen", { entry: {} })).value as unknown as {
      flowId: string
    }
    expect(page.withdraw()?.flow?.flowId).toBe(second.flowId)
    const stale = await page.request("withdrawEvent", {
      flowId: first.flowId,
      event: { type: "max" },
    })
    expect(stale.failure?.code).toBe("invariant")
    expect((await page.request("withdrawClose", second)).value).toBeNull()
    expect(page.withdraw()).toEqual({ methods: { fresh: true, bridge: [] } })
    expect((await page.request("withdrawClose", second)).ok).toBe(true)
  })

  it.each([
    ["compliant on Ethereum", undefined, { status: "compliant" }],
    [
      "blocked on the bridge chain, with the policy's reason",
      { type: "route", chainId: 8453, coin: "USDC" },
      { status: "blocked", reason: BLOCKED },
    ],
  ])(
    "screens the recipient on the chain the withdrawal lands on: %s",
    async (_case, route, screening) => {
      const blocksOnBase: AddressScreener = {
        screen: (_address, chainId) =>
          Promise.resolve(
            chainId === 8453 ? { compliant: false, reason: BLOCKED } : { compliant: true },
          ),
      }
      const page = await signedIn(
        account(() => Promise.resolve(facts(Network.MAINNET, PROD)), {
          recipients: recipientsOf({ screener: blocksOnBase }),
        }),
      )
      const { flowId } = (
        await page.request("withdrawOpen", { entry: { recipient: RECIPIENT, atAmount: true } })
      ).value as unknown as { flowId: string }
      if (route) await page.request("withdrawEvent", { flowId, event: route })
      await vi.waitFor(() => expect(page.withdraw()?.flow?.recipient?.screening).toEqual(screening))
    },
  )

  it("shows a screen that gave no verdict as an error", async () => {
    const offline: AddressScreener = { screen: () => Promise.reject(new WalletError("timeout")) }
    const page = await signedIn(
      account(() => Promise.resolve(facts(Network.SANDBOX, {})), {
        recipients: recipientsOf({ screener: offline }),
      }),
    )
    await page.request("withdrawOpen", { entry: { recipient: RECIPIENT, atAmount: true } })
    await vi.waitFor(() =>
      expect(page.withdraw()?.flow?.recipient?.screening).toEqual({
        status: "error",
        failure: expect.objectContaining({ code: "timeout" }),
      }),
    )
  })

  it("refuses to open before the page knows the network's routes", async () => {
    const page = await signedIn(
      account(() => Promise.reject(new Error("no L1"))),
      false,
    )
    const opened = await page.request("withdrawOpen", { entry: {} })
    expect({ ok: opened.ok, code: opened.failure?.code, withdraw: page.withdraw() }).toEqual({
      ok: false,
      code: "unknown",
      withdraw: undefined,
    })
  })
})

/** A promise the test settles. */
function later<T = void>() {
  let settle!: (value: T) => void
  const promise = new Promise<T>((resolve) => (settle = resolve))
  return { promise, settle }
}

const FEE = DAI / 2n
/** The executor the burn pays takes `FEE`. */
const PRICED = quotesOf({ executor: () => Promise.resolve({ fee: FEE, beneficiary: undefined }) })
const BURN = `0x${"0b".repeat(32)}`

/**
 * An account whose burn the test moves: it builds until `built`, asks the passkey through the
 * account's own signer, then waits for `sent` and `mined`. `sheet` answers the passkey: a closed
 * sheet answers nothing.
 */
function burning(over: Partial<OpenedAccount> = {}) {
  const prompting = memoryStore(false)
  const built = later()
  const sheet = later<boolean>()
  const sent = later()
  const mined = later()
  const burned: WithdrawPlan[] = []
  const signer = passkeySigner(async () => {
    prompting.set(true)
    const signed = await sheet.promise
    prompting.set(false)
    // Only a closed sheet matters here: the signer refuses any answer before checking another.
    return signed ? Promise.reject(new Error("signed")) : undefined
  }, new Uint8Array(64))
  const held = account(() => Promise.resolve(facts(Network.SANDBOX, {})), {
    withdrawQuotes: PRICED,
    prompting: prompting.readonly,
    // A payment's settle reads its receipt.
    node: { getTxReceipt: () => Promise.resolve({ blockNumber: 1 }) } as never,
    async burnWithdrawal(_op, plan, _screener, onStage, onSent) {
      burned.push(plan)
      await built.promise
      onStage("proving")
      await signer(Buffer.alloc(32)).catch((e: unknown) => {
        if ((e as Error).message !== "the app did not sign: signed") throw e
      })
      await sent.promise
      onSent({ localId: "wdraw_1", txHash: BURN })
      await mined.promise
      return {
        localId: "wdraw_1",
        recipient: plan.recipient,
        phase: "l2_mined",
      } as WithdrawalRecord
    },
    ...over,
  })
  return { held, built, sheet, sent, mined, burned }
}

/** The flow on a review it can confirm: 12.5 DAI to RECIPIENT. */
async function reviewed(page: Awaited<ReturnType<typeof signedIn>>) {
  const { flowId } = (
    await page.request("withdrawOpen", { entry: { recipient: RECIPIENT, atAmount: true } })
  ).value as unknown as { flowId: string }
  await vi.waitFor(() => expect(page.withdraw()?.flow?.view.canMax).toBe(true))
  await page.request("withdrawEvent", {
    flowId,
    event: { type: "typed", text: "12.5", side: "from" },
  })
  await page.request("withdrawEvent", { flowId, event: { type: "review" } })
  return flowId
}

describe("confirming a withdrawal", () => {
  it("burns the review's plan, replies once the node has it, and follows it to its block", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    expect(page.withdraw()?.flow?.view.valid).toBe(true)
    const beat = () => page.withdraw()?.flow?.beat
    const replied = page.request("withdraw", { flowId })
    await vi.waitFor(() => expect(beat()).toBe("preparing"))
    burn.built.settle()
    await vi.waitFor(() => expect(beat()).toBe("signing"))
    burn.sheet.settle(true)
    await vi.waitFor(() => expect(beat()).toBe("proving"))
    burn.sent.settle()
    expect(await replied).toEqual({ ok: true, value: { localId: "wdraw_1", txHash: BURN } })
    expect(beat()).toBe("sent")
    burn.mined.settle()
    await vi.waitFor(() => expect(beat()).toBeUndefined())
    expect({
      localId: page.withdraw()?.flow?.localId,
      burned: burn.burned.map((plan) => ({ to: plan.recipient, atomic: plan.burnAtomic })),
    }).toEqual({
      localId: "wdraw_1",
      burned: [{ to: getAddress(RECIPIENT), atomic: (125n * DAI) / 10n }],
    })
  })

  it.each([
    {
      refusal: "a review whose fee can't be read",
      over: {
        withdrawQuotes: quotesOf({ executor: () => Promise.reject(new WalletError("timeout")) }),
      },
    },
    {
      refusal: "a recipient the screening has not cleared",
      over: {
        recipients: recipientsOf({
          screener: { screen: () => Promise.resolve({ compliant: false }) },
        }),
      },
    },
  ])("refuses $refusal, and burns nothing", async ({ over }) => {
    const burn = burning(over)
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const refused = await page.request("withdraw", { flowId })
    expect({ code: refused.failure?.code, burned: burn.burned.length }).toEqual({
      code: "invariant",
      burned: 0,
    })
  })

  it("refuses a flow off its review", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    await page.request("withdrawEvent", { flowId, event: { type: "back" } })
    const refused = await page.request("withdraw", { flowId })
    expect({ code: refused.failure?.code, burned: burn.burned.length }).toEqual({
      code: "invariant",
      burned: 0,
    })
  })

  it("replies aborted to a closed passkey sheet, and leaves the review as it was", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const replied = page.request("withdraw", { flowId })
    burn.built.settle()
    await vi.waitFor(() => expect(page.withdraw()?.flow?.beat).toBe("signing"))
    burn.sheet.settle(false)
    expect((await replied).failure?.code).toBe("aborted")
    const flow = page.withdraw()!.flow!
    expect({
      step: flow.step,
      beat: flow.beat,
      failure: flow.failure,
      operations: burn.held.operations.view.get().records.length,
    }).toEqual({ step: "review", beat: undefined, failure: undefined, operations: 0 })
  })

  it("replies a failed burn's failure, which the flow's review shows", async () => {
    const burn = burning({
      burnWithdrawal: () => Promise.reject(new WalletError("tx.failed", "the node refused")),
    })
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const failed = await page.request("withdraw", { flowId })
    const flow = page.withdraw()!.flow!
    expect({ reply: failed.failure?.code, step: flow.step, shown: flow.failure?.code }).toEqual({
      reply: "tx.failed",
      step: "review",
      shown: "tx.failed",
    })
  })

  it.each([
    ["Assertion failed: insufficient fee payer balance", "sponsorship.paused"],
    ["Assertion failed: Gas settings exceed whitelist max_fee", "sponsorship.feesTooHigh"],
    ["Assertion failed: allowance exhausted", "sponsorship.allowanceExhausted"],
  ] as const)(
    "replies a burn the sponsor refused (%s) as %s in the catalog's words, which the review shows",
    async (thrown, code) => {
      const burn = burning({ burnWithdrawal: () => Promise.reject(new Error(thrown)) })
      const page = await signedIn(burn.held)
      const flowId = await reviewed(page)
      const failed = await page.request("withdraw", { flowId })
      const flow = page.withdraw()!.flow!
      const worded = { code, message: errorWords[code] }
      expect({
        reply: failed.failure && { code: failed.failure.code, message: failed.failure.message },
        step: flow.step,
        shown: flow.failure && { code: flow.failure.code, message: flow.failure.message },
      }).toEqual({ reply: worded, step: "review", shown: worded })
    },
  )

  it("cancels a burn the flow closes while it builds", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const replied = page.request("withdraw", { flowId })
    await vi.waitFor(() => expect(page.withdraw()?.flow?.beat).toBe("preparing"))
    await page.request("withdrawClose", { flowId })
    burn.built.settle()
    expect((await replied).failure?.code).toBe("aborted")
    expect(burn.held.operations.view.get().records).toEqual([])
  })

  it("goes on with a burn the flow closes once its proof starts", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const replied = page.request("withdraw", { flowId })
    burn.built.settle()
    burn.sheet.settle(true)
    await vi.waitFor(() => expect(page.withdraw()?.flow?.beat).toBe("proving"))
    await page.request("withdrawClose", { flowId })
    burn.sent.settle()
    expect(await replied).toEqual({ ok: true, value: { localId: "wdraw_1", txHash: BURN } })
  })

  it("refuses a payment while a burn runs", async () => {
    const burn = burning()
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const replied = page.request("withdraw", { flowId })
    await vi.waitFor(() => expect(page.withdraw()?.flow?.beat).toBe("preparing"))
    const paid = await page.request("send", { tag: "bob", amount: "1" })
    expect(paid.failure).toEqual({
      code: "operation.running",
      message: errorWords["operation.running"],
    })
    burn.built.settle()
    burn.sheet.settle(true)
    burn.sent.settle()
    expect((await replied).ok).toBe(true)
  })

  it("refuses a burn while a payment runs, and says why on the flow's review", async () => {
    const paying = later<Sent>()
    const burn = burning({
      send: async () => ({ ...(await paying.promise), included: Promise.resolve() }),
    })
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    const paid = page.request("send", { tag: "bob", amount: "1" })
    await vi.waitFor(() =>
      expect(burn.held.operations.running.get().map((op) => op.flow)).toEqual(["send"]),
    )
    const refused = await page.request("withdraw", { flowId })
    const flow = page.withdraw()!.flow!
    expect({
      failure: refused.failure,
      step: flow.step,
      shown: flow.failure?.code,
      burned: burn.burned.length,
    }).toEqual({
      failure: { code: "operation.running", message: errorWords["operation.running"] },
      step: "review",
      shown: "operation.running",
      burned: 0,
    })
    paying.settle({ txHash: "0x01" })
    expect((await paid).ok).toBe(true)
  })
})

/** A swap that lands `amountOut` USDC base units for 100 DAI, less `fee` and the relayer's tip. */
const swapQuote = (amountOut: bigint, fee = FEE): SwapQuote => ({
  fee: {
    withdrawalFee: fee,
    withdrawalRelayerTip: WITHDRAW_RELAYER_TIP,
    swapRelayerTip: 0n,
    proverTip: 0n,
    floorAtomic: fee + WITHDRAW_RELAYER_TIP,
  },
  estimate: { amountOut, decimals: 6 },
})
const USDC_ON_ETHEREUM = {
  type: "route",
  chainId: l1ChainIdForNetwork(Network.SANDBOX),
  coin: "USDC",
}

/** A flow opened on `page` at `text` DAI to RECIPIENT, after `route`. */
async function atAmount(page: Awaited<ReturnType<typeof signedIn>>, route?: object, text = "100") {
  const { flowId } = (
    await page.request("withdrawOpen", { entry: { recipient: RECIPIENT, atAmount: true } })
  ).value as unknown as { flowId: string }
  await vi.waitFor(() => expect(page.withdraw()?.flow?.view.canMax).toBe(true))
  if (route) await page.request("withdrawEvent", { flowId, event: route })
  await page.request("withdrawEvent", {
    flowId,
    event: { type: "typed", text, side: "from" },
  })
  return flowId
}

describe("the flow's live quote", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it.each([
    {
      case: "DAI straight to Ethereum, priced from the executor's fee",
      network: Network.SANDBOX,
      quotes: PRICED,
      route: undefined,
      shown: {
        coin: "DAI",
        feeAtomic: (FEE + WITHDRAW_RELAYER_TIP).toString(),
        receivedAtomic: (100n * DAI - FEE - WITHDRAW_RELAYER_TIP).toString(),
        valid: true,
      },
    },
    {
      case: "an executor whose fee can't be read",
      network: Network.SANDBOX,
      quotes: quotesOf({ executor: () => Promise.reject(new WalletError("timeout")) }),
      route: undefined,
      shown: { coin: "DAI", notice: "quote-failed", valid: false },
    },
    {
      case: "a coin testnet can't swap to, withdrawn as DAI",
      network: Network.TESTNET,
      quotes: PRICED,
      route: { type: "route", chainId: l1ChainIdForNetwork(Network.TESTNET), coin: "USDC" },
      shown: {
        coin: "DAI",
        feeAtomic: (FEE + WITHDRAW_RELAYER_TIP).toString(),
        receivedAtomic: (100n * DAI - FEE - WITHDRAW_RELAYER_TIP).toString(),
        notice: "no-swaps",
        valid: true,
      },
    },
  ])("shows $case", async ({ network, quotes, route, shown }) => {
    const features = network === Network.TESTNET ? STAGING : {}
    const page = await signedIn(
      account(() => Promise.resolve(facts(network, features)), { withdrawQuotes: quotes }),
    )
    await atAmount(page, route)
    await vi.waitFor(() => {
      const view = page.withdraw()!.flow!.view
      expect({
        coin: view.coin,
        feeAtomic: view.feeAtomic,
        receivedAtomic: view.receivedAtomic,
        notice: view.notice,
        valid: view.valid,
      }).toEqual({ feeAtomic: undefined, receivedAtomic: undefined, notice: undefined, ...shown })
    })
  })

  it("carries a swap's estimate, and keeps its review unconfirmable until withdraw sends swaps", async () => {
    const burn = burning({
      withdrawQuotes: quotesOf({
        executor: () => Promise.resolve({ fee: FEE, beneficiary: undefined }),
        simulate: () => Promise.resolve(swapQuote(99_000_000n)),
      }),
    })
    const page = await signedIn(burn.held)
    const flowId = await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.receivedAtomic).toBe("99000000"))
    await page.request("withdrawEvent", { flowId, event: { type: "review" } })
    const { step, view } = page.withdraw()!.flow!
    const refused = await page.request("withdraw", { flowId })
    expect({
      step,
      fee: view.feeAtomic,
      unsendable: view.unsendable,
      valid: view.valid,
      refused: refused.failure?.code,
      burned: burn.burned.length,
    }).toEqual({
      step: "review",
      fee: (FEE + WITHDRAW_RELAYER_TIP).toString(),
      unsendable: "swap",
      valid: false,
      refused: "invariant",
      burned: 0,
    })
  })

  it("keeps a mainnet DAI review unconfirmable while nothing pays the burn's fee there", async () => {
    const burn = burning({ readWithdrawFacts: () => Promise.resolve(facts(Network.MAINNET, PROD)) })
    const page = await signedIn(burn.held)
    const flowId = await reviewed(page)
    await vi.waitFor(() =>
      expect(page.withdraw()?.flow?.recipient?.screening.status).toBe("compliant"),
    )
    const { view } = page.withdraw()!.flow!
    const refused = await page.request("withdraw", { flowId })
    expect({
      coin: view.coin,
      priced: view.feeAtomic !== undefined,
      unsendable: view.unsendable,
      valid: view.valid,
      refused: refused.failure?.code,
      burned: burn.burned.length,
    }).toEqual({
      coin: "DAI",
      priced: true,
      unsendable: "fees",
      valid: false,
      refused: "invariant",
      burned: 0,
    })
  })

  it.each([
    { verdict: "blocked", screen: () => Promise.resolve({ compliant: false }), valid: false },
    { verdict: "error", screen: () => Promise.reject(new WalletError("timeout")), valid: false },
    { verdict: "compliant", screen: () => Promise.resolve({ compliant: true }), valid: true },
  ])(
    "lets a priced review be confirmed only when the screening clears the recipient: $verdict",
    async ({ verdict, screen, valid }) => {
      const burn = burning({ recipients: recipientsOf({ screener: { screen } }) })
      const page = await signedIn(burn.held)
      const flowId = await reviewed(page)
      await vi.waitFor(() =>
        expect(page.withdraw()?.flow?.recipient?.screening.status).toBe(verdict),
      )
      const { view } = page.withdraw()!.flow!
      expect({ priced: view.feeAtomic !== undefined, valid: view.valid }).toEqual({
        priced: true,
        valid,
      })
      if (valid) return
      const refused = await page.request("withdraw", { flowId })
      expect({ refused: refused.failure?.code, burned: burn.burned.length }).toEqual({
        refused: "invariant",
        burned: 0,
      })
    },
  )

  /** A sandbox page whose swaps price at `market` USDC base units, its app shown while `visible`. */
  async function swapping() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] })
    const visible = memoryStore(true)
    const market = { amountOut: 99_000_000n, fee: FEE }
    const page = await signedIn(
      account(() => Promise.resolve(facts(Network.SANDBOX, {})), {
        withdrawQuotes: quotesOf({
          simulate: () => Promise.resolve(swapQuote(market.amountOut, market.fee)),
          page: { pace: createPace(), visible, now: () => Date.now() },
        }),
      }),
    )
    const shown = () => page.withdraw()?.flow?.view.receivedAtomic
    return { page, visible, market, shown }
  }

  it("reads a swap's quote again every 30 s while the flow shows it, and not while the app is hidden", async () => {
    const { page, visible, market, shown } = await swapping()
    await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(shown()).toBe("99000000"))
    market.amountOut = 98_000_000n
    await vi.advanceTimersByTimeAsync(29_000)
    const before = shown()
    await vi.advanceTimersByTimeAsync(1_000)
    const after = shown()
    visible.set(false)
    market.amountOut = 97_000_000n
    await vi.advanceTimersByTimeAsync(90_000)
    const hidden = shown()
    visible.set(true)
    await vi.waitFor(() => expect(shown()).toBe("97000000"))
    expect({ before, after, hidden }).toEqual({
      before: "99000000",
      after: "98000000",
      hidden: "98000000",
    })
  })

  it("reads a quote over 60 s old again when a flow shows it, even while the app is hidden", async () => {
    const { page, visible, market, shown } = await swapping()
    const flowId = await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(shown()).toBe("99000000"))
    await page.request("withdrawClose", { flowId })
    visible.set(false)
    market.amountOut = 98_000_000n
    await vi.advanceTimersByTimeAsync(20_000)
    const young = await atAmount(page, USDC_ON_ETHEREUM)
    await vi.advanceTimersByTimeAsync(0)
    const cached = shown()
    await page.request("withdrawClose", { flowId: young })
    await vi.advanceTimersByTimeAsync(41_000)
    await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(shown()).toBe("98000000"))
    expect(cached).toBe("99000000")
  })

  it("says the fee changed when a refresh re-prices the review, with the new figures", async () => {
    const { page, market } = await swapping()
    const flowId = await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.receivedAtomic).toBe("99000000"))
    await page.request("withdrawEvent", { flowId, event: { type: "review" } })
    const opened = page.withdraw()!.flow!.view.feeChanged
    market.fee = 2n * FEE
    await vi.advanceTimersByTimeAsync(30_000)
    const { view } = page.withdraw()!.flow!
    expect({ opened, changed: view.feeChanged, fee: view.feeAtomic }).toEqual({
      opened: false,
      changed: true,
      fee: (2n * FEE + WITHDRAW_RELAYER_TIP).toString(),
    })
  })

  it("says the fee moved past the amount step when it grows over From", async () => {
    const { page, market } = await swapping()
    const flowId = await atAmount(page, USDC_ON_ETHEREUM, "1")
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.feeAtomic).toBeDefined())
    await page.request("withdrawEvent", { flowId, event: { type: "review" } })
    market.fee = 2n * DAI
    await vi.advanceTimersByTimeAsync(30_000)
    expect(page.withdraw()!.flow!.view.notice).toBe("fee-moved")
  })

  it("shows the last fee, as pricing, while a new amount is priced", async () => {
    const quoted = later<SwapQuote>()
    const quotes = quotesOf({
      simulate: ({ amountAtomic }) =>
        amountAtomic === 100n * DAI ? Promise.resolve(swapQuote(99_000_000n)) : quoted.promise,
    })
    const page = await signedIn(
      account(() => Promise.resolve(facts(Network.SANDBOX, {})), { withdrawQuotes: quotes }),
    )
    const flowId = await atAmount(page, USDC_ON_ETHEREUM)
    await vi.waitFor(() => expect(page.withdraw()?.flow?.view.pricing).toBe(false))
    const typed = await page.request("withdrawEvent", {
      flowId,
      event: { type: "typed", text: "101", side: "from" },
    })
    const { view } = typed.value as unknown as WithdrawFlowState
    quoted.settle(swapQuote(98_000_000n))
    expect({ fee: view.feeAtomic, pricing: view.pricing, received: view.receivedAtomic }).toEqual({
      fee: (FEE + WITHDRAW_RELAYER_TIP).toString(),
      pricing: true,
      received: undefined,
    })
  })
})
