import { describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { relayRequestId, type RelayL1Operation } from "@obsidion/app-client/relay_calls.js"
import { IntentDepositSubsidyAbi, SipaIntent } from "@obsidion/l1-contracts/intent_sipa.js"
import { DepositSubsidyAbi } from "@obsidion/l1-contracts/artifacts.js"
import { L1OperationCondition } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import {
  decodeFunctionData,
  toFunctionSelector,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import {
  MAX_RELAY_TTL_SECONDS,
  quoteRelay,
  readRelayPricing,
  RELAY_GAS_LIMITS,
  RELAY_TTL_SECONDS,
  relayTipGas,
  RelayNotSponsoredError,
  type RelayOperationKind,
} from "../../../src/services/relay/relayQuote.js"
import {
  immediateOperationInteractions,
  sponsoredRelayInteractions,
  type SponsoredRelay,
} from "../../../src/services/relay/sponsoredRelay.js"
import { buildSipaSweepRelays } from "../../../src/services/sipa/sipaIntents.js"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const ROLLUP = address("a1")
const USER = AztecAddress.fromBigIntUnsafe(0xa11cen)
const SPONSOR = AztecAddress.fromBigIntUnsafe(0x5b0n)
const GWEI = 10n ** 9n
const NOW = 1_800_000_000n
// One AZTEC is worth 0.00002 ETH, so a unit of gas at 10 gwei costs 0.0005 AZTEC.
const ETH_PER_AZTEC = 2n * 10n ** 7n
const AZTEC_PER_GAS = (10n * GWEI * 10n ** 12n) / ETH_PER_AZTEC + 1n
// L1 suggests a priority fee of 1 gwei, and a tip pays for twice that.
const PRIORITY_AZTEC_PER_GAS = (GWEI * 10n ** 12n) / ETH_PER_AZTEC + 1n
const TIP_AZTEC_PER_GAS = AZTEC_PER_GAS + 2n * PRIORITY_AZTEC_PER_GAS
const PRICING = {
  aztecPerGas: AZTEC_PER_GAS,
  priorityAztecPerGas: PRIORITY_AZTEC_PER_GAS,
  l1Timestamp: NOW,
}
const CAPS = { maxRelayTip: 10n ** 21n, maxLatencyTip: 0n }

/** An L1 client that serves the latest block and the rollup's AZTEC price. */
function l1Client(opts: { baseFee?: bigint | null; ethPerAztec?: bigint } = {}): PublicClient {
  const { baseFee = 10n * GWEI, ethPerAztec = ETH_PER_AZTEC } = opts
  return {
    getBlock: async () => ({ baseFeePerGas: baseFee, timestamp: NOW }),
    estimateMaxPriorityFeePerGas: async () => GWEI,
    readContract: async ({ address, functionName }: { address: Address; functionName: string }) => {
      expect([address, functionName]).toEqual([ROLLUP, "getEthPerFeeAsset"])
      return ethPerAztec
    },
  } as unknown as PublicClient
}

type RelayCall = { call: string; user: AztecAddress; params: Record<string, unknown>; fields: Fr[] }

/** A RelaySponsor stub: its utilities answer from `state`, and its calls return tagged interactions. */
function sponsorStub(
  state: {
    subscribed?: boolean
    limits?: Record<string, bigint>
    caps?: { max_relay_tip: bigint; max_latency_tip: bigint }
  } = {},
) {
  const {
    subscribed = true,
    limits = {},
    caps = { max_relay_tip: 10n ** 21n, max_latency_tip: 0n },
  } = state
  const reads: string[] = []
  const simulated = (name: string, result: unknown) => ({
    simulate: async ({ from }: { from: AztecAddress }) => {
      expect(from).toBe(USER)
      reads.push(name)
      return { result }
    },
  })
  const relays = Object.fromEntries(
    [16, 32, 64, 128, 256, 512, 1024, 2048].map((size) => [
      `relay_${size}_fields`,
      (user: AztecAddress, params: Record<string, unknown>, fields: Fr[]): RelayCall => ({
        call: `relay_${size}_fields`,
        user,
        params,
        fields,
      }),
    ]),
  )
  const sponsor = {
    address: SPONSOR,
    methods: {
      ...relays,
      subscribe: (user: AztecAddress) => ({ call: "subscribe", user }),
      is_subscribed: (user: AztecAddress) => simulated(`is_subscribed:${user}`, subscribed),
      get_tip_caps: () => simulated("get_tip_caps", caps),
      get_max_gas_limit: (target: EthAddress, selector: number) =>
        simulated(
          `get_max_gas_limit:${target}:${selector}`,
          limits[`${target.toString().toLowerCase()}:${selector}`] ?? 0n,
        ),
    },
  }
  return { sponsor: sponsor as never as SponsoredRelay["sponsor"], reads }
}

const relayOf = (sponsor: SponsoredRelay["sponsor"], client = l1Client()): SponsoredRelay => ({
  sponsor,
  user: USER,
  l1Client: client,
  rollup: ROLLUP,
})

const TARGET = address("7a")
const SELECTOR = 0x12345678
const operation = (argsLen = 64, target = TARGET): RelayL1Operation => ({
  target: EthAddress.fromString(target),
  calldata: Buffer.concat([Buffer.from("12345678", "hex"), Buffer.alloc(argsLen, 7)]),
})
const limitKey = (target: Address, selector: number) => `${target}:${selector}`

/** The calldata a relay call carries: its selector, then the bytes its fields hold. */
function calldataOf({ params, fields }: RelayCall): Hex {
  const args = Buffer.concat(fields.map((field) => field.toBuffer().subarray(1)))
  const selector = (params.selector as number).toString(16).padStart(8, "0")
  return `0x${selector}${args.subarray(0, params.args_len as number).toString("hex")}`
}

describe("readRelayPricing", () => {
  it("prices gas in AZTEC at the latest base fee and at the suggested priority fee, rounded up", async () => {
    expect(await readRelayPricing(l1Client(), ROLLUP)).toEqual(PRICING)
    expect(AZTEC_PER_GAS).toBe(500_000_000_000_001n)
  })

  it.each([
    ["a block without a base fee", { baseFee: null }, /no base fee/],
    ["a rollup without a price", { ethPerAztec: 0n }, /no AZTEC price/],
  ])("refuses %s", async (_, opts, error) => {
    await expect(readRelayPricing(l1Client(opts), ROLLUP)).rejects.toThrow(error)
  })
})

describe("quoteRelay", () => {
  it.each(Object.keys(RELAY_GAS_LIMITS) as RelayOperationKind[])(
    "quotes a %s at its gas limit, twice the current price, a tip for what the relayer counts and its lifetime",
    (kind) => {
      const salt = new Fr(5n)
      const quote = quoteRelay(
        kind,
        PRICING,
        { maxGasLimit: 10_000_000n, tipCaps: { ...CAPS, maxRelayTip: 10n ** 24n } },
        { salt, calldataBytes: 68 },
      )

      expect(quote).toEqual({
        gasLimit: RELAY_GAS_LIMITS[kind],
        maxAztecPerGas: 2n * AZTEC_PER_GAS,
        relayTip: relayTipGas(RELAY_GAS_LIMITS[kind], 68) * TIP_AZTEC_PER_GAS,
        deadline: NOW + RELAY_TTL_SECONDS[kind],
        latencyTip: 0n,
        latencyDeadline: 0n,
        salt,
      })
      expect(RELAY_TTL_SECONDS[kind]).toBeLessThanOrEqual(MAX_RELAY_TTL_SECONDS)
    },
  )

  it("stays within the sponsor's gas limit and tip cap", () => {
    const quote = quoteRelay("migration", PRICING, {
      maxGasLimit: 900_000n,
      tipCaps: { maxRelayTip: 12n, maxLatencyTip: 0n },
    })

    expect(quote.gasLimit).toBe(900_000n)
    expect(quote.relayTip).toBe(12n)
  })

  it("offers the first prover a latency tip that is due within its own lifetime", () => {
    const sponsor = { maxGasLimit: 10_000_000n, tipCaps: { maxRelayTip: 1n, maxLatencyTip: 50n } }
    const quote = quoteRelay("withdrawal", PRICING, sponsor, {
      latency: { tip: 30n, ttlSeconds: 1800n },
    })

    expect(quote.latencyTip).toBe(30n)
    expect(quote.latencyDeadline).toBe(NOW + 1800n)
    expect(quote.latencyDeadline).toBeLessThanOrEqual(quote.deadline)
  })

  it("lowers a latency tip to the sponsor's cap, and offers none when the cap is zero", () => {
    const latency = { tip: 80n, ttlSeconds: 1800n }
    const capped = quoteRelay(
      "withdrawal",
      PRICING,
      { maxGasLimit: 1n, tipCaps: { maxRelayTip: 1n, maxLatencyTip: 50n } },
      { latency },
    )
    const none = quoteRelay("withdrawal", PRICING, { maxGasLimit: 1n, tipCaps: CAPS }, { latency })

    expect(capped.latencyTip).toBe(50n)
    expect([none.latencyTip, none.latencyDeadline]).toEqual([0n, 0n])
  })

  it("gives each request its own salt", () => {
    const sponsor = { maxGasLimit: 1n, tipCaps: CAPS }
    expect(quoteRelay("recordUpdate", PRICING, sponsor).salt).not.toEqual(
      quoteRelay("recordUpdate", PRICING, sponsor).salt,
    )
  })

  it.each([
    ["a function without a gas limit", { maxGasLimit: 0n, tipCaps: CAPS }, {}, /no gas limit/],
    [
      "a lifetime past the ledger's day",
      { maxGasLimit: 1n, tipCaps: CAPS },
      { ttlSeconds: 24n * 3600n },
      /lives at most/,
    ],
    [
      "a latency tip due after the request's deadline",
      { maxGasLimit: 1n, tipCaps: { maxRelayTip: 1n, maxLatencyTip: 50n } },
      { ttlSeconds: 600n, latency: { tip: 1n, ttlSeconds: 601n } },
      /latency tip is due within/,
    ],
  ])("refuses %s", (_, sponsor, opts, error) => {
    expect(() => quoteRelay("recordUpdate", PRICING, sponsor, opts)).toThrow(error)
  })
})

describe("sponsoredRelayInteractions", () => {
  const limits = { [limitKey(TARGET, SELECTOR)]: 2_000_000n }

  it("requests each operation from the user's allowance at one quote, and reports its id", async () => {
    const { sponsor, reads } = sponsorStub({ limits })
    const operations = [operation(64), operation(600)]

    const { interactions, requests } = await sponsoredRelayInteractions(
      relayOf(sponsor),
      operations.map((operation) => ({ operation, kind: "recordUpdate" as const })),
    )

    const calls = interactions as unknown as RelayCall[]
    expect(calls.map(({ call }) => call)).toEqual(["relay_16_fields", "relay_32_fields"])
    for (const [i, call] of calls.entries()) {
      const { quote, id } = requests[i]!
      expect(call.user).toBe(USER)
      expect(calldataOf(call)).toBe(`0x${operations[i]!.calldata.toString("hex")}`)
      expect(call.params).toMatchObject({
        target: operations[i]!.target,
        gas_limit: RELAY_GAS_LIMITS.recordUpdate,
        max_aztec_per_gas: 2n * AZTEC_PER_GAS,
        relay_tip:
          relayTipGas(RELAY_GAS_LIMITS.recordUpdate, operations[i]!.calldata.length) *
          TIP_AZTEC_PER_GAS,
        deadline: NOW + 3600n,
        salt: quote.salt,
      })
      expect(id).toBe(relayRequestId(SPONSOR, operations[i]!, quote))
    }
    expect(requests[0]!.id).not.toBe(requests[1]!.id)
    // Both operations call one L1 function, so its limit is read once.
    expect(reads.filter((read) => read.startsWith("get_max_gas_limit"))).toHaveLength(1)
  })

  it("quotes a request with its own lifetime and latency tip", async () => {
    const { sponsor } = sponsorStub({
      limits,
      caps: { max_relay_tip: 10n ** 20n, max_latency_tip: 40n },
    })

    const { interactions, requests } = await sponsoredRelayInteractions(relayOf(sponsor), [
      {
        operation: operation(),
        kind: "withdrawal",
        quoteOptions: { ttlSeconds: 7200n, latency: { tip: 40n, ttlSeconds: 900n } },
      },
    ])

    expect(requests[0]!.quote).toMatchObject({
      deadline: NOW + 7200n,
      latencyTip: 40n,
      latencyDeadline: NOW + 900n,
    })
    expect((interactions as unknown as RelayCall[])[0]!.params).toMatchObject({
      latency_tip: 40n,
      latency_deadline: NOW + 900n,
    })
  })

  it("subscribes a user who holds no allowance, before the first request", async () => {
    const { sponsor } = sponsorStub({ limits, subscribed: false })

    const { interactions } = await sponsoredRelayInteractions(relayOf(sponsor), [
      { operation: operation(), kind: "migration" },
    ])

    expect(interactions).toEqual([
      { call: "subscribe", user: USER },
      expect.objectContaining({ call: "relay_16_fields" }),
    ])
  })

  it("refuses a function the sponsor does not pay for", async () => {
    const { sponsor } = sponsorStub({ limits })
    const unlisted = operation(64, address("7b"))

    const refused = sponsoredRelayInteractions(relayOf(sponsor), [
      { operation: operation(), kind: "migration" },
      { operation: unlisted, kind: "migration" },
    ])

    await expect(refused).rejects.toThrow(RelayNotSponsoredError)
    await expect(refused).rejects.toThrow(/0x12345678 on 0x7b7b/)
  })

  it("sends nothing for no requests", async () => {
    const { sponsor, reads } = sponsorStub()
    expect(await sponsoredRelayInteractions(relayOf(sponsor), [])).toEqual({
      interactions: [],
      requests: [],
    })
    expect(reads).toEqual([])
  })
})

describe("immediateOperationInteractions", () => {
  const broadcastOperation = {
    target: EthAddress.fromString(TARGET),
    payoutToken: EthAddress.fromString(address("d0")),
    calldata: operation().calldata,
    condition: L1OperationCondition.immediate(),
  }

  it("broadcasts through the Broadcaster on a deployment without a relay", async () => {
    const broadcast = vi.fn(() => ({ call: "broadcast" } as never))

    const interactions = await immediateOperationInteractions(
      undefined,
      broadcastOperation,
      "recordUpdate",
      broadcast,
    )

    expect(interactions).toEqual([{ call: "broadcast" }])
    expect(broadcast).toHaveBeenCalledWith(broadcastOperation)
  })

  it("relays the same call through the sponsor on a deployment with one", async () => {
    const { sponsor } = sponsorStub({ limits: { [limitKey(TARGET, SELECTOR)]: 2_000_000n } })
    const broadcast = vi.fn()

    const [call] = (await immediateOperationInteractions(
      relayOf(sponsor),
      broadcastOperation,
      "recordUpdate",
      broadcast,
    )) as unknown as RelayCall[]

    expect(call!.call).toBe("relay_16_fields")
    expect(calldataOf(call!)).toBe(`0x${broadcastOperation.calldata.toString("hex")}`)
    expect(broadcast).not.toHaveBeenCalled()
  })

  it("refuses to relay a withdrawal finalization", async () => {
    const { sponsor } = sponsorStub()
    await expect(
      immediateOperationInteractions(
        relayOf(sponsor),
        { ...broadcastOperation, condition: L1OperationCondition.messageInOutbox() },
        "recordUpdate",
        vi.fn(),
      ),
    ).rejects.toThrow(/not relayed/)
  })
})

describe("buildSipaSweepRelays", () => {
  const SUBSIDY = address("77")
  const BENEFICIARY = address("be")
  const DAI = address("d1")
  const USDC = address("c1")
  const intentData = `0x${"55".repeat(32)}` as Hex
  const sweepOf = (abi: typeof DepositSubsidyAbi | typeof IntentDepositSubsidyAbi, name: string) =>
    Number(toFunctionSelector(abi.find((item) => item.type === "function" && item.name === name)!))
  const params = {
    recipient: AztecAddress.fromBigIntUnsafe(0xbee0n),
    sharedSecretSalt: new Fr(9n),
    resweepable: true,
    intentHash: `0x${"11".repeat(32)}` as Hex,
    sipa: address("22"),
    sipaFactory: address("33"),
    intent: SipaIntent.Deposit,
    deployArgs: {
      implementation: address("44"),
      intentHash: `0x${"11".repeat(32)}` as Hex,
      recoveryCommitment: `0x${"00".repeat(32)}` as Hex,
      rollupVersion: 7n,
      resweepable: true,
      forwardingTable: address("99"),
    },
    intentData,
    proofs: "0x" as Hex,
    chainId: 31337n,
    routes: [DAI, USDC].map((token) => ({ token, portal: address("aa"), depositSubsidy: SUBSIDY })),
  }
  const notifier = () => {
    const notify = vi.fn((...args: unknown[]) => ({ call: "notify", args }))
    return { token: { methods: { notify_sipa_recipient: notify } } as never, notify }
  }
  const sweepRelay = (sponsor: SponsoredRelay["sponsor"], tipRecipient = BENEFICIARY) => ({
    ...relayOf(sponsor),
    tipRecipient,
  })

  it.each([
    [
      "deploys and sweeps a SIPA without code",
      false,
      IntentDepositSubsidyAbi,
      "deployAndSweepForSubsidy",
    ],
    ["sweeps a SIPA with code", true, DepositSubsidyAbi, "sweepForSubsidy"],
  ] as const)(
    "%s through each route's subsidy, with the sweep tip to the fee beneficiary",
    async (_, deployed, abi, functionName) => {
      const selector = sweepOf(abi, functionName)
      const { sponsor } = sponsorStub({ limits: { [limitKey(SUBSIDY, selector)]: 5_000_000n } })
      const { token, notify } = notifier()

      const { interactions, requests } = await buildSipaSweepRelays(token, sweepRelay(sponsor), {
        ...params,
        deployed,
      })

      const [event, ...sweeps] = interactions as unknown as [{ call: string }, ...RelayCall[]]
      expect(event.call).toBe("notify")
      expect(notify.mock.calls[0]![0]).toBe(params.recipient)
      expect(sweeps).toHaveLength(2)
      expect(requests.map(({ kind }) => kind)).toEqual(["depositSweep", "depositSweep"])
      for (const [i, sweep] of sweeps.entries()) {
        expect(sweep.user).toBe(USER)
        expect((sweep.params.target as EthAddress).toString()).toBe(SUBSIDY)
        expect(sweep.params.gas_limit).toBe(RELAY_GAS_LIMITS.depositSweep)
        expect(sweep.params.deadline).toBe(NOW + RELAY_TTL_SECONDS.depositSweep)
        const decoded = decodeFunctionData({ abi, data: calldataOf(sweep) } as never) as {
          functionName: string
          args: readonly unknown[]
        }
        const args = decoded.args.map((arg) => String(arg).toLowerCase())
        expect(decoded.functionName).toBe(functionName)
        expect(args).toContain(BENEFICIARY)
        expect(args).toContain(params.routes[i]!.token)
        expect(args).toContain(intentData)
      }
    },
  )

  it("subscribes the payer between the event and the sweeps", async () => {
    const selector = sweepOf(DepositSubsidyAbi, "sweepForSubsidy")
    const { sponsor } = sponsorStub({
      subscribed: false,
      limits: { [limitKey(SUBSIDY, selector)]: 5_000_000n },
    })

    const { interactions } = await buildSipaSweepRelays(notifier().token, sweepRelay(sponsor), {
      ...params,
      deployed: true,
      routes: params.routes.slice(0, 1),
    })

    expect((interactions as unknown as { call: string }[]).map(({ call }) => call)).toEqual([
      "notify",
      "subscribe",
      "relay_16_fields",
    ])
  })

  it("refuses a zero tip recipient", async () => {
    const { sponsor } = sponsorStub()
    await expect(
      buildSipaSweepRelays(notifier().token, sweepRelay(sponsor, address("00")), {
        ...params,
        deployed: true,
      }),
    ).rejects.toThrow(/tip recipient/)
  })
})
