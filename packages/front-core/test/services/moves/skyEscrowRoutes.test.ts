import { describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { ETH_USD_FEED_DECIMALS } from "@oxide/oxide-client/eth_usd_price_feed.js"
import { predictSkyEscrowAddressLocally, SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import { mappingSlot } from "@obsidion/sdk"
import {
  concatHex,
  decodeFunctionData,
  getAddress,
  keccak256,
  multicall3Abi,
  parseGwei,
} from "viem"
import type { Address, Hex, StateOverride } from "viem"
import { holdingCatalog } from "../../../src/engine/holdings"
import { listHoldings, readyHolding } from "../../../src/core/services/holdings/listHoldings"
import { skyEscrowRoutes } from "../../../src/core/services/moves/skyEscrowRoutes"
import type { SkyEscrowQuote } from "../../../src/core/services/moves/skyEscrowRoutes"
import type { MovesL1 } from "../../../src/core/services/moves/moveReads"
import { ADAPTERS, DAI, DAI_PORTAL, SKY_DEPLOYMENT, SKY_ESCROW_LISTING } from "./fixtures"
import { SKY_EXECUTOR, SKY_FACTORY, SUSDS, SUSDS_PORTAL } from "./fixtures"
import { moveRoutesContract } from "./moveRoutesContract"

/** The DAI bridge's plain executor's subsidy, which no move out prices with. */
const SUBSIDY = "0x0000000000000000000000000000000000005b51" as Address
/** The Sky executor's subsidy, whose feed prices the release and the escrow tips. */
const SKY_SUBSIDY = "0x0000000000000000000000000000000000005b52" as Address
const FEED = "0x000000000000000000000000000000000000feed" as Address
const RECOVERY_TX = `0x${"ce".repeat(32)}` as const
const RECOVERY = `0x${"42".repeat(20)}` as const
const NONCE = `0x${"3e".repeat(32)}` as Hex
const COMMITMENT = `0x00${"ab".repeat(31)}` as Hex
const DAI_BALANCE_SLOT = 2n
const NOW = 1_700_000_000n
const GAS_USED = 300_000n
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
/** Shares are worth two DAI each. */
const RATE = 2n

/**
 * An L1 with the factory, the Sky executor and the vault; the escrows' DAI, code and events are
 * settable. Only the Sky subsidy's feed answers, so a tip priced elsewhere throws.
 */
function fakeL1() {
  const state = {
    dai: new Map<string, bigint>(),
    code: new Set<string>(),
    spent: false,
    events: [] as {
      address: Address
      eventName: string
      args: Record<string, unknown>
      blockNumber: bigint
    }[],
    /** Each `getContractEvents` range asked. */
    asked: [] as { address: Address; eventName: string; fromBlock: bigint; toBlock: bigint }[],
  }
  const client = {
    getChainId: async () => 31337,
    getBlockNumber: async () => 7n,
    getBlock: async ({ blockNumber }: { blockNumber?: bigint } = {}) => ({
      number: blockNumber ?? 7n,
      baseFeePerGas: parseGwei("10"),
      timestamp: NOW + (blockNumber ?? 7n) * 12n,
    }),
    estimateMaxPriorityFeePerGas: async () => parseGwei("1"),
    getCode: async ({ address }: { address: Address }) =>
      state.code.has(address.toLowerCase()) ? ("0x6080" as Hex) : undefined,
    getContractEvents: async (query: {
      address: Address
      eventName: string
      fromBlock: bigint
      toBlock: bigint
    }) => {
      const { address, eventName, fromBlock, toBlock } = query
      state.asked.push({ address, eventName, fromBlock, toBlock })
      return state.events
        .filter((e) => same(e.address, query.address) && e.eventName === query.eventName)
        .filter((e) => e.blockNumber >= query.fromBlock && e.blockNumber <= query.toBlock)
        .map((e) => ({ ...e, transactionHash: RECOVERY_TX }))
    },
    call: async () => ({ data: undefined }),
    simulateBlocks: async ({ blocks }: { blocks: { calls: { args: unknown[] }[] }[] }) => [
      {
        calls: [
          blocks[0]!.calls[0]!.args.length === 6
            ? { status: "success", result: 0n, gasUsed: GAS_USED, data: "0x", logs: [] }
            : { status: "failure", error: new Error("no data"), gasUsed: 0n },
        ],
      },
    ],
    readContract: vi.fn(
      async ({
        address,
        functionName,
        args,
        stateOverride,
      }: {
        address: Address
        functionName: string
        args?: readonly unknown[]
        stateOverride?: StateOverride
      }) => {
        switch (functionName) {
          case "DAI_PORTAL":
            return DAI_PORTAL
          case "SUSDS_PORTAL":
            return SUSDS_PORTAL
          case "PORTAL":
            return SUSDS_PORTAL
          case "SUBSIDY":
            return address.toLowerCase() === SKY_EXECUTOR.toLowerCase() ? SKY_SUBSIDY : SUBSIDY
          case "PRICE_FEED":
            if (!same(address, SKY_SUBSIDY)) throw new Error(`no feed read at ${address}`)
            return FEED
          case "latestRoundData":
            if (!same(address, FEED)) throw new Error(`no feed at ${address}`)
            return [0n, 3000n * 10n ** ETH_USD_FEED_DECIMALS, 0n, NOW, 0n]
          case "asset":
            return DAI
          case "symbol":
            return address.toLowerCase() === DAI.toLowerCase() ? "DAI" : "sUSDS"
          case "decimals":
            return 18
          case "convertToAssets":
            return (args![0] as bigint) * RATE
          case "convertToShares":
            return (args![0] as bigint) / RATE
          case "$isWithdrawalSpent":
            return state.spent
          case "balanceOf": {
            const holder = args![0] as Address
            const wanted = mappingSlot(holder, DAI_BALANCE_SLOT)
            const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
            if (hit) return BigInt(hit.value)
            return state.dai.get(holder.toLowerCase()) ?? 0n
          }
          default:
            throw new Error(`unexpected read ${functionName}`)
        }
      },
    ),
  }
  return { client: client as unknown as MovesL1, state }
}

const catalog = holdingCatalog(SKY_DEPLOYMENT, { portal: DAI_PORTAL }, [SKY_ESCROW_LISTING])
const holding = () => readyHolding(listHoldings(catalog, ADAPTERS), "fea-sky-sandbox")

// bb's poseidon does not run under this package's vitest beside the sdk's oxide imports; the
// port's `commitment` is the executor port's (`l1MoveReads`), which the sandbox suites cover.
const routesOver = (client: MovesL1) => ({
  ...skyEscrowRoutes(client),
  commitment: async (salt: Fr, owner: AztecAddress) =>
    keccak256(concatHex([salt.toString() as Hex, owner.toString() as Hex])),
})

describe("skyEscrowRoutes keeps the MoveRoutes contract", () => {
  moveRoutesContract(async () => ({
    routes: routesOver(fakeL1().client),
    holding: holding(),
    adapters: ADAPTERS,
    amount: 10n ** 20n,
  }))
})

describe("skyEscrowRoutes", () => {
  const AMOUNT = 10n ** 20n

  it("reads the factory's portals, the Sky executor and its subsidy once", async () => {
    const { client, state } = fakeL1()
    const routes = skyEscrowRoutes(client)
    const route = await routes.read(holding(), ADAPTERS)
    expect(route).toMatchObject({
      featureId: "fea-sky-sandbox",
      chainId: 31337,
      factory: SKY_FACTORY,
      executor: getAddress(SKY_EXECUTOR),
      executorFee: 0n,
      withdrawalSubsidy: getAddress(SKY_SUBSIDY),
      deployment: {
        base: { portal: DAI_PORTAL, token: DAI },
        held: { portal: SUSDS_PORTAL, token: SUSDS, asset: DAI },
      },
    })
    expect(await routes.read(holding(), ADAPTERS)).toBe(route)
    expect(await routes.released(route, "out", `0x${"01".repeat(32)}`)).toBe(false)
    state.spent = true
    expect(await routes.released(route, "out", `0x${"01".repeat(32)}`)).toBe(true)
  })

  it("refuses a factory that deposits into other portals than the holding's bridges", async () => {
    const { client } = fakeL1()
    const reads = client.readContract as unknown as ReturnType<typeof vi.fn>
    reads.mockImplementationOnce(async () => `0x${"d9".repeat(20)}`)
    await expect(skyEscrowRoutes(client).read(holding(), ADAPTERS)).rejects.toMatchObject({
      code: "holding.unsupported",
    })
  })

  it("quotes a move out as the escrow settles it: both DAI tips come off what lands, priced by the Sky executor's subsidy", async () => {
    const { client } = fakeL1()
    const routes = skyEscrowRoutes(client)
    const route = await routes.read(holding(), ADAPTERS)
    const quote = (await routes.quote(route, "out", AMOUNT)) as SkyEscrowQuote
    const reads = (client.readContract as unknown as ReturnType<typeof vi.fn>).mock.calls
    const feedReads = reads.filter(([call]) => call.functionName === "PRICE_FEED")
    expect(feedReads.length).toBeGreaterThan(0)
    expect(feedReads.every(([call]) => same(call.address, SKY_SUBSIDY))).toBe(true)
    const { release, escrow } = quote.escrowTips
    expect(release).toBeGreaterThan(0n)
    expect(escrow).toBeGreaterThan(0n)
    const net = AMOUNT * RATE - release - escrow
    expect(quote).toMatchObject({
      direction: "out",
      amount: AMOUNT,
      proverTip: 0n,
      routed: net / RATE,
      relayerTip: AMOUNT - net / RATE,
      conversionFee: 0n,
      conversionOut: net,
      expectedOut: net,
      minOut: 0n,
      conversionMinOut: 0n,
      routeGas: GAS_USED,
    })
    await expect(routes.quote(route, "in", AMOUNT)).rejects.toMatchObject({
      code: "holding.exitOnly",
    })
    await expect(routes.quote(route, "out", 1n)).rejects.toMatchObject({
      code: "move.tipsExceedAmount",
    })
  })

  it("builds the burn to the escrow the args predict, on the Sky executor", async () => {
    const routes = skyEscrowRoutes(fakeL1().client)
    const route = await routes.read(holding(), ADAPTERS)
    const quote = await routes.quote(route, "out", AMOUNT)
    const args = {
      direction: "out" as const,
      minOut: 0n,
      conversionMinOut: 0n,
      recipientCommitment: COMMITMENT,
      from: AztecAddress.ZERO,
      amount: AMOUNT,
      proverTip: 0n,
      relayerTip: quote.relayerTip,
      recovery: { salt: new Fr(2n), account: RECOVERY },
      nonce: NONCE,
    }
    const move = routes.build(route, args, quote)
    const recoveryCommitment = deriveRecoveryCommitment(new Fr(2n), EthAddress.fromString(RECOVERY))
    const escrowArgs = {
      route: SkyRoute.Unstake,
      recipientCommitment: COMMITMENT,
      recoveryCommitment: recoveryCommitment.toString() as Hex,
      relayerTip: (quote as SkyEscrowQuote).escrowTips.escrow,
      nonce: NONCE,
    }
    const escrow = predictSkyEscrowAddressLocally(SKY_FACTORY, escrowArgs)
    expect(move).toMatchObject({
      target: escrow,
      executor: getAddress(SKY_EXECUTOR),
      calls: [{ target: SKY_FACTORY, call: "deployAndExecute" }],
      escrow: { factory: SKY_FACTORY, address: escrow, tip: escrowArgs.relayerTip },
    })
    expect(move.withdrawal.escrow).toMatchObject({
      sky: { ...escrowArgs, factory: SKY_FACTORY },
      executor: getAddress(SKY_EXECUTOR),
      withdrawalFee: 0n,
      broadcaster: SKY_DEPLOYMENT.bridges[0]!.tuple.l2Broadcaster,
    })
    expect(() => routes.build(route, args, { ...quote, escrowTips: undefined } as never)).toThrow()
    expect(() => routes.build(route, { ...args, direction: "in" }, quote)).toThrow()
  })

  it("owns the burns of its factory, and reads a move's outcome from events in the range asked, not code", async () => {
    const { client, state } = fakeL1()
    const routes = skyEscrowRoutes(client)
    const route = await routes.read(holding(), ADAPTERS)
    const burn = {
      txHash: "0x01",
      timestampMs: 0,
      withdrawalId: `0x${"01".repeat(32)}` as Hex,
      executor: SKY_EXECUTOR,
      amount: 1n,
      nonce: NONCE,
      calls: [],
      payloadBytes: 0,
      destination: DAI_PORTAL as Address,
      recipientCommitment: COMMITMENT,
    }
    const escrow = { factory: SKY_FACTORY, address: `0x${"ec".repeat(20)}` as const, tip: 1n }
    expect(routes.owns(route, { ...burn, escrow })).toBe(true)
    expect(routes.owns(route, burn)).toBe(false)
    const move = { escrow }
    const range = { from: 10n, to: 19n }
    expect(await routes.outcome(route, { escrow: undefined }, range)).toBeUndefined()
    expect(state.asked).toEqual([])
    expect(await routes.outcome(route, move, range)).toBeUndefined()
    expect(state.asked).toEqual([
      { address: SKY_FACTORY, eventName: "EscrowExecuted", fromBlock: 10n, toBlock: 19n },
      { address: escrow.address, eventName: "EscrowRecovered", fromBlock: 10n, toBlock: 19n },
    ])
    // A recovery deploys the escrow too: code alone says nothing.
    state.code.add(escrow.address)
    expect(await routes.outcome(route, move, range)).toBeUndefined()
    const to = `0x${"7a".repeat(20)}` as const
    const recovery = {
      address: escrow.address,
      eventName: "EscrowRecovered",
      args: { token: DAI, target: to, amount: 5n },
      blockNumber: 25n,
    }
    state.events.push(recovery)
    // Past the range asked: not seen until the cursor reaches its block.
    expect(await routes.outcome(route, move, range)).toBeUndefined()
    expect(await routes.outcome(route, move, { from: 20n, to: 29n })).toEqual({
      kind: "recovered",
      txHash: RECOVERY_TX,
      to,
      at: Number(NOW + 25n * 12n) * 1000,
    })
    const run = {
      address: SKY_FACTORY,
      eventName: "EscrowExecuted",
      args: { escrow },
      blockNumber: 12n,
    }
    state.events.push(run)
    expect(await routes.outcome(route, move, range)).toMatchObject({ kind: "ran" })
    expect(await routes.limits(route)).toMatchObject({ maxRedeem: expect.any(BigInt) })
    expect(await routes.assetsOf(route, 5n)).toBe(10n)
    expect(await routes.usdPerAsset(holding())).toBe(10n ** 18n)
  })

  it("recovers a funded escrow nobody ran: deploys and recovers in one call, signed", async () => {
    const { client, state } = fakeL1()
    const routes = skyEscrowRoutes(client)
    const route = await routes.read(holding(), ADAPTERS)
    const salts = { recipient: new Fr(1n), recovery: new Fr(2n) }
    const recoveryCommitment = deriveRecoveryCommitment(
      salts.recovery,
      EthAddress.fromString(RECOVERY),
    )
    const escrowArgs = {
      route: SkyRoute.Unstake,
      recipientCommitment: COMMITMENT,
      recoveryCommitment: recoveryCommitment.toString() as Hex,
      relayerTip: 7n,
      nonce: NONCE,
    }
    const address = predictSkyEscrowAddressLocally(SKY_FACTORY, escrowArgs)
    const move = {
      id: "m1",
      featureId: "fea-sky-sandbox",
      rail: "skyEscrow" as const,
      escrow: { factory: SKY_FACTORY, address, tip: 7n },
      direction: "out" as const,
      amount: AMOUNT,
      route: { steps: [], payloadBytes: 0 },
      nonce: NONCE,
      recipientCommitment: COMMITMENT,
      scanFrom: 1n,
      phase: "burned" as const,
      startTime: 0,
    }
    const signed: Hex[] = []
    const keys = {
      salts,
      account: RECOVERY,
      sign: async (digest: Hex) => {
        signed.push(digest)
        return `0x${"5e".repeat(65)}` as Hex
      },
    }
    const to = `0x${"7a".repeat(20)}` as const
    // Empty: nothing to recover.
    await expect(routes.recover!(route, move, keys, to)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
    state.dai.set(address.toLowerCase(), 100n)
    const call = await routes.recover!(route, move, keys, to)
    expect(signed).toHaveLength(1)
    const [calls] = decodeFunctionData({ abi: multicall3Abi, data: call.data }).args as readonly [
      readonly { target: Address }[],
    ]
    expect(calls.map((c) => c.target)).toEqual([SKY_FACTORY, address])

    state.code.add(address.toLowerCase())
    expect((await routes.recover!(route, move, keys, to)).to).toBe(address)
    // Other keys do not open the escrow.
    const other = { ...keys, salts: { ...salts, recovery: new Fr(9n) } }
    await expect(routes.recover!(route, move, other, to)).rejects.toMatchObject({
      code: "move.noRecovery",
    })
  })
})
