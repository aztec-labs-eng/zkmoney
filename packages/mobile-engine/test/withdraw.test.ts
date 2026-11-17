/**
 * The withdraw flow over the bridge: the routes each network's profile offers, and the flow the app
 * moves with requests, as JSON both ways.
 */
import { parseServedFeatures, type Features } from "@obsidion/config-client"
import { createPace } from "@obsidion/core/cadence"
import { l1ChainIdForNetwork, Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"
import type { OxideDeployment } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  createCatchUp,
  createMilestones,
  createOperations,
  createProver,
  createWithdrawals,
  memoryBackend,
  memoryStore,
  openDatabase,
  passThroughScreener,
  queries,
  type AddressScreener,
} from "@obsidion/front-core"
import { afterEach, describe, expect, it, vi } from "vitest"
import { accountActions, signedInReads, type AccountReads } from "../src/app/actions"
import { createEngine, type OpenedAccount } from "../src/app/engine"
import { serve, type PageEntry } from "../src/app/serve"
import { withdrawFacts } from "../src/app/withdraw"
import type { EngineState, WithdrawFlowState } from "../src/protocol"
import { recipientsOf } from "./support/recipients"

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
  screener: AddressScreener = passThroughScreener,
  reads: AccountReads = signedInReads(ADDRESS),
): OpenedAccount => ({
  address: ADDRESS,
  actions: accountActions(reads),
  operations: createOperations({ db: openDatabase(memoryBackend()), now: Date.now }),
  milestones: createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 }),
  withdrawals: createWithdrawals({ db: openDatabase(memoryBackend()), now: Date.now }),
  withdrawalTasks: () => [],
  readWithdrawFacts: read,
  recipients: recipientsOf({ screener }),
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
      failure?: { code: string }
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
      view: { fundsAtomic: ((125n * DAI) / 10n).toString(), overspent: false, valid: false },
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
        account(() => Promise.resolve(facts(Network.MAINNET, PROD)), blocksOnBase),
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
    const page = await signedIn(account(() => Promise.resolve(facts(Network.SANDBOX, {})), offline))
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

describe("the withdraw gate", () => {
  const gated = (reads: Partial<AccountReads>) =>
    signedIn(
      account(() => Promise.resolve(facts(Network.SANDBOX, {})), passThroughScreener, {
        ...signedInReads(ADDRESS),
        ...reads,
      }),
    )

  it("refuses a withdraw its verdict blocks, and opens no flow", async () => {
    const page = await gated({ oldWithdrawable: memoryStore(true).readonly })
    const opened = await page.request("withdrawOpen", { entry: { recipient: RECIPIENT } })
    expect({
      ok: opened.ok,
      failure: opened.failure,
      flow: page.withdraw()?.flow,
      verdict: page.states.at(-1)?.account?.actions?.withdraw,
    }).toEqual({
      ok: false,
      failure: expect.objectContaining({
        code: "invariant",
        detail: expect.stringMatching(/refund$/),
      }),
      flow: undefined,
      verdict: "refund",
    })
  })

  it("opens a withdraw its verdict leaves open", async () => {
    const page = await gated({})
    const opened = await page.request("withdrawOpen", { entry: {} })
    expect(opened.ok).toBe(true)
    await vi.waitFor(() =>
      expect(page.withdraw()?.flow?.flowId).toBe(
        (opened.value as unknown as { flowId: string }).flowId,
      ),
    )
  })

  it("asks the verdict at each open, whatever blocks it", async () => {
    const lock = memoryStore<{ state: "pending" | "held" | "released"; checked: boolean }>({
      state: "pending",
      checked: true,
    })
    const page = await gated({ lock: lock.readonly })
    expect((await page.request("withdrawOpen", { entry: {} })).ok).toBe(true)
    lock.set({ state: "held", checked: true })
    expect((await page.request("withdrawOpen", { entry: {} })).failure).toMatchObject({
      code: "invariant",
      detail: expect.stringMatching(/upgrade$/),
    })
  })
})
