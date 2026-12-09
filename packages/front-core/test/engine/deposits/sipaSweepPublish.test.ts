/**
 * A SIPA's publication on a Broadcaster deployment and on a relay deployment. Both must carry the token's `SIPA`
 * event: a wallet tells that its broadcast landed, and a fresh device finds its slots, by that event alone.
 */
// @vitest-environment node
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { WalletError } from "@obsidion/core/errors"
import {
  MAX_SPONSORED_CALLS,
  OxideSipaIntent,
  RELAY_TTL_SECONDS,
  type SipaSweepParams,
  type SponsoredRelay,
} from "@obsidion/sdk"
import type { Address, Hex } from "viem"
import { sipaSweepPublication } from "../../../src/engine/deposits/sipaSweepPublish"

const address = (byte: string) => `0x${byte.repeat(20)}` as Address
const BENEFICIARY = address("be")
const EXECUTOR = address("e0")
const TABLE = address("fb")
const SUBSIDY = address("5b")
const NOW = 1_800_000_000n
const PAYER = AztecAddress.fromBigIntUnsafe(0xa11cen)
const RECIPIENT = AztecAddress.fromBigIntUnsafe(0xbee0n)
const SALT = new Fr(9n)
const RELAY = {
  ledger: `0x${"0e".repeat(32)}`,
  sponsor: `0x${"05".repeat(32)}`,
  vault: address("7a"),
  executor: address("7b"),
}

const tuple = (relay?: typeof RELAY) =>
  ({
    forwardingTable: TABLE,
    operationExecutor: EXECUTOR,
    ...(relay ? { relay } : {}),
  } as OxideEnvTuple)

type Call = { call: string; args: unknown[] }
/** A contract whose every method returns the call it was asked for. */
const contract = () =>
  ({
    methods: new Proxy(
      {},
      {
        get:
          (_, call: string) =>
          (...args: unknown[]): Call => ({ call, args }),
      },
    ),
  } as never)

/** A relay sponsor that pays for every L1 function. */
function sponsor(subscribed: boolean): SponsoredRelay["sponsor"] {
  const simulated = (result: unknown) => ({ simulate: async () => ({ result }) })
  const calls = contract() as { methods: Record<string, (...args: unknown[]) => Call> }
  return {
    address: AztecAddress.fromStringUnsafe(RELAY.sponsor),
    methods: new Proxy(
      {},
      {
        get: (_, name: string) =>
          name === "is_subscribed"
            ? () => simulated(subscribed)
            : name === "get_tip_caps"
            ? () => simulated({ max_relay_tip: 10n ** 20n, max_latency_tip: 0n })
            : name === "get_max_gas_limit"
            ? () => simulated(5_000_000n)
            : calls.methods[name],
      },
    ),
  } as never
}

const l1Client = {
  getBlock: async () => ({ baseFeePerGas: 10n ** 10n, timestamp: NOW }),
  estimateMaxPriorityFeePerGas: async () => 10n ** 9n,
  readContract: async () => 2n * 10n ** 7n,
} as never

function page(opts: { subscribed?: boolean; beneficiary?: string } = {}) {
  const asked: { relay: unknown; user: AztecAddress }[] = []
  return {
    asked,
    chain: {
      sipaDeploymentTable: () => ({
        read: async () => ({
          deployment: {},
          rows: [],
          ...("beneficiary" in opts
            ? { beneficiary: opts.beneficiary }
            : { beneficiary: BENEFICIARY }),
        }),
      }),
      sponsoredRelay: async (_wallet: unknown, relay: unknown, user: AztecAddress) => {
        asked.push({ relay, user })
        return {
          sponsor: sponsor(opts.subscribed ?? true),
          user,
          l1Client,
          rollup: address("a1"),
        }
      },
    } as never,
  }
}

const sweep = (tokens: string[], extra: Partial<SipaSweepParams> = {}): SipaSweepParams => ({
  recipient: RECIPIENT,
  sharedSecretSalt: SALT,
  resweepable: true,
  intentHash: `0x${"11".repeat(32)}` as Hex,
  sipa: address("22"),
  deployed: true,
  sipaFactory: address("33"),
  intent: OxideSipaIntent.Deposit,
  deployArgs: {
    implementation: address("44"),
    intentHash: `0x${"11".repeat(32)}` as Hex,
    recoveryCommitment: `0x${"00".repeat(32)}` as Hex,
    rollupVersion: 7n,
    resweepable: true,
    forwardingTable: TABLE,
  },
  intentData: `0x${"55".repeat(32)}` as Hex,
  proofs: "0x",
  chainId: 31337n,
  routes: tokens.map((byte) => ({
    token: address(byte),
    portal: address("aa"),
    depositSubsidy: SUBSIDY,
  })),
  ...extra,
})

const publish = (
  p: ReturnType<typeof page>,
  t: OxideEnvTuple,
  params: SipaSweepParams,
  riding?: number,
  fit?: { first: string },
) => {
  let broadcasterAsked = 0
  return sipaSweepPublication(p, {} as never, t, {
    notifier: contract(),
    broadcaster: async () => {
      broadcasterAsked++
      return contract()
    },
    payer: PAYER,
    sweep: params,
    ...(riding === undefined ? {} : { riding }),
    ...(fit ? { fit } : {}),
  }).then((published) => ({
    ...published,
    calls: published.interactions as unknown as Call[],
    broadcasterAsked,
  }))
}

/** The salt a publication's `SIPA` event carries, when its first call is that event. */
const eventSalt = ([first]: Call[]) =>
  first?.call === "notify_sipa_recipient"
    ? JSON.stringify(first.args, (_, v) => (typeof v === "bigint" ? v.toString() : v))
    : undefined

const code = (err: unknown) => (err instanceof WalletError ? err.code : err)

describe("sipaSweepPublication", () => {
  it("broadcasts on a deployment without a relay, and asks for no sponsor", async () => {
    const p = page()
    const { calls, relayRequests, broadcasterAsked } = await publish(p, tuple(), sweep(["d1"]))

    expect(calls[0]!.call).toBe("notify_sipa_recipient")
    expect(calls.slice(1).every(({ call }) => call.startsWith("broadcast_l1_operation"))).toBe(true)
    expect(calls).toHaveLength(2)
    expect(relayRequests).toBeUndefined()
    expect(broadcasterAsked).toBe(1)
    expect(p.asked).toEqual([])
  })

  it("requests relays from the payer's allowance on a relay deployment, and never broadcasts", async () => {
    const p = page()
    const { calls, relayRequests, broadcasterAsked } = await publish(
      p,
      tuple(RELAY),
      sweep(["d1", "c1"]),
    )

    expect(calls.map(({ call }) => call.replace(/_\d+_fields$/, ""))).toEqual([
      "notify_sipa_recipient",
      "relay",
      "relay",
    ])
    expect(calls.slice(1).every(({ args }) => args[0] === PAYER)).toBe(true)
    expect(broadcasterAsked).toBe(0)
    expect(p.asked).toEqual([{ relay: RELAY, user: PAYER }])
    expect(relayRequests).toHaveLength(2)
    expect(new Set(relayRequests!.map(({ id }) => id)).size).toBe(2)
    expect(relayRequests!.every(({ id }) => /^0x[0-9a-f]{64}$/.test(id))).toBe(true)
    expect(relayRequests!.map(({ deadline }) => deadline)).toEqual(
      Array(2).fill(Number(NOW + RELAY_TTL_SECONDS.depositSweep)),
    )
  })

  it("sends the same SIPA event on a relay deployment as on a broadcast", async () => {
    const broadcast = await publish(page(), tuple(), sweep(["d1"]))
    const relayed = await publish(page(), tuple(RELAY), sweep(["d1"]))

    expect(eventSalt(relayed.calls)).toBeDefined()
    expect(eventSalt(relayed.calls)).toContain(SALT.toString())
    expect(eventSalt(relayed.calls)).toBe(eventSalt(broadcast.calls))
  })

  it("subscribes a payer with no allowance in the same tx, after the event", async () => {
    const { calls } = await publish(page({ subscribed: false }), tuple(RELAY), sweep(["d1"]))

    expect(calls.map(({ call }) => call.replace(/_\d+_fields$/, ""))).toEqual([
      "notify_sipa_recipient",
      "subscribe",
      "relay",
    ])
    expect(calls[1]!.args).toEqual([PAYER])
  })

  it("pays the sweep tip to the table's fee beneficiary", async () => {
    const { calls } = await publish(page(), tuple(RELAY), sweep(["d1"]))
    const fields = (calls[1]!.args[2] as Fr[]).map((f) => f.toBuffer().subarray(1))
    const calldata = Buffer.concat(fields).toString("hex")

    expect(calldata).toContain(BENEFICIARY.slice(2))
    expect(calldata).not.toContain(EXECUTOR.slice(2))
  })

  it.each([
    ["none", undefined],
    ["the zero address", address("00")],
    ["the operation executor", EXECUTOR],
  ])("refuses a relayed sweep when the table's beneficiary is %s", async (_, beneficiary) => {
    await expect(
      publish(page({ beneficiary }), tuple(RELAY), sweep(["d1"])).catch((err) => {
        throw code(err)
      }),
    ).rejects.toBe("config.invalid")
  })

  it("refuses a publication over the sponsored call limit before anything is sent", async () => {
    // A first relay: the event, `subscribe`, three sweeps and one recovery post are six calls.
    const first = page({ subscribed: false })
    await expect(
      publish(first, tuple(RELAY), sweep(["d1", "c1", "b1"]), 1).catch((err) => {
        throw code(err)
      }),
    ).rejects.toBe("deposit.broadcastTooLarge")

    const within = await publish(page(), tuple(RELAY), sweep(["d1", "c1", "b1"]), 1)
    expect(within.calls.length + 1).toBe(MAX_SPONSORED_CALLS)
  })

  /** The swept token of each relay call, read from its calldata fields. */
  const sweptTokens = (calls: Call[], tokens: string[]) =>
    calls
      .filter(({ call }) => call.startsWith("relay"))
      .map(({ args }) => {
        const fields = (args[2] as Fr[]).map((f) => f.toBuffer().subarray(1))
        const calldata = Buffer.concat(fields).toString("hex")
        return tokens.find((byte) => calldata.includes(byte.repeat(20)))
      })

  describe("fitting an address published before its funds", () => {
    const tokens = ["d1", "c1", "b1"]
    const fit = { first: address("c1") }

    it("names the sweeps a first relay has room for, the given token's first, then the table's order", async () => {
      // The event, `subscribe` and one recovery post leave two calls.
      const { calls, relayRequests } = await publish(
        page({ subscribed: false }),
        tuple(RELAY),
        sweep(tokens),
        1,
        fit,
      )

      expect(calls.length + 1).toBe(MAX_SPONSORED_CALLS)
      expect(sweptTokens(calls, tokens)).toEqual(["c1", "d1"])
      expect(relayRequests).toHaveLength(2)
    })

    it("names every sweep when the tx has room for them", async () => {
      const { calls } = await publish(page(), tuple(RELAY), sweep(tokens), 1, fit)

      expect(sweptTokens(calls, tokens)).toEqual(["c1", "d1", "b1"])
    })

    it("refuses a publication with no room for one sweep", async () => {
      await expect(
        publish(page({ subscribed: false }), tuple(RELAY), sweep(tokens), 3, fit).catch((err) => {
          throw code(err)
        }),
      ).rejects.toBe("deposit.broadcastTooLarge")
    })

    it("cuts nothing from a broadcast", async () => {
      const { calls } = await publish(page(), tuple(), sweep(tokens), 3, fit)

      // Two operations share a Broadcaster call, so three sweeps take two.
      expect(calls).toHaveLength(3)
    })
  })

  it("refuses to relay a legacy SIPA that has no code", async () => {
    const legacy = { deployArgs: { recoveryAddress: address("99") } as never }
    await expect(
      publish(page(), tuple(RELAY), sweep(["d1"], { ...legacy, deployed: false })).catch((err) => {
        throw code(err)
      }),
    ).rejects.toBe("deposit.sweepUnsponsored")
  })
})
