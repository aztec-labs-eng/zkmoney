// @vitest-environment node
/** A deposit address's broadcast asks a relayer to sweep each token the address holds. */
import { afterEach, describe, expect, it, vi } from "vitest"
import { toFunctionSelector, type Address } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple, SipaGeneration } from "@obsidion/core/types"
import type { BroadcastJobOf, BroadcastRelay, SipaDepositFields } from "@obsidion/front-core"
import { MAINNET_DAI, MAINNET_USDC } from "@obsidion/l1-contracts/deposit_tokens.js"
import { encodeDeployAndSweep } from "@obsidion/l1-contracts/sipa_factory.js"
import { MULTICALL3_ADDRESS } from "@obsidion/l1-contracts/sipa_sweep_call.js"
import { BATCH_FEE_ROOM, buildDepositIntent } from "@obsidion/sdk"
import { slotExecutor } from "@obsidion/wallet-features/flows/broadcasts/slotExecutor"
import { testRotations } from "../../support/backupAdd"
import { assignReads } from "../../support/fakeReads"
import { feeRowTable } from "../../support/feeRowTable"
import { closeTestSession, defaultConfig } from "../../support/page"
import {
  allowanceReads,
  REGISTERED_RELAY_DEADLINE,
  relayContracts,
  relayedCall,
  l1Reads,
  relayL1,
  relaySponsor,
  relayWallet,
  sentBatch,
  TX_HASH,
} from "../../support/relayBatches"
import { openTestSession } from "../../support/session"
import { seedSipaDeposit } from "../../support/sipaDeposits"

const DAI = MAINNET_DAI.toString() as Address
const USDC = MAINNET_USDC.toString() as Address
const FACTORY = `0x${"fa".repeat(20)}` as Address
/** The deployment's earlier SIPA set, whose factory has no `deployAndSweep`. */
const EARLIER: SipaGeneration = {
  depositSIPAFactory: `0x${"fe".repeat(20)}`,
  forwardingTable: `0x${"fc".repeat(20)}`,
}
const FEE_JAR = `0x${"f1".repeat(20)}` as Address
const TUPLE = {
  version: "v6",
  gitSha: "",
  timestamp: "2026-10-14T00:00:00.000Z",
  deployedAt: "2026-10-14T00:00:00.000Z",
  portal: `0x${"a0".repeat(20)}`,
  token: DAI,
  feeToken: DAI,
  l2Token: `0x${"01".repeat(32)}`,
  enclaveUrl: "https://enclave.example/rpc",
  pcr0: "",
  rollupVersion: "1",
  depositSIPAFactory: FACTORY,
  forwardingTable: `0x${"fb".repeat(20)}`,
  priorSipaGenerations: [EARLIER],
  relayExecutor: `0x${"e0".repeat(20)}`,
  feeJar: FEE_JAR,
} as OxideEnvTuple
const ADDRESS = `0x${"e1".repeat(20)}` as Address
const IMPLEMENTATION = `0x${"1c".repeat(20)}` as Address
const RECIPIENT_HASH = `0x${"02".repeat(32)}` as const
const COMMITMENT = `0x${"03".repeat(32)}` as const
const SALT = `0x0${"5a".repeat(31)}a`
const USER = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
/** What the address commits to: a deposit to `RECIPIENT_HASH`. */
const INTENT = buildDepositIntent({
  implementation: IMPLEMENTATION,
  recipientCommitment: RECIPIENT_HASH,
})
/** `Multicall3.aggregate3`, which sweeps an address of a factory without `deployAndSweep`. */
const AGGREGATE3 = Number(toFunctionSelector("aggregate3((address,bool,bytes)[])"))
/** The rail that pays the account's broadcasts. */
const RAIL = relaySponsor()

const job = (relays?: BroadcastRelay[]) =>
  ({
    address: ADDRESS,
    kind: "deposit",
    source: { type: "slot" },
    ...(relays && { relays }),
  } as BroadcastJobOf<"slot">)

/** The factory's sweep of `token` from the address, as a relay request on the rail names it. */
const sweepOf = (token: Address) =>
  relayedCall(RAIL, {
    to: FACTORY,
    data: encodeDeployAndSweep({
      recoveryCommitment: COMMITMENT,
      resweepable: true,
      token,
      relayer: FEE_JAR,
      intentData: INTENT.intentData,
      proofs: INTENT.proofs,
    }),
  })

/** A request for `token` made just now. */
const live = (token: Address): BroadcastRelay => ({
  token,
  requestId: `0x${"11".repeat(32)}`,
  deadline: REGISTERED_RELAY_DEADLINE,
  attempt: 0,
})

/** A request for `token` that no relayer ran in time, after `attempt` earlier ones. */
const expired = (token: Address, attempt: number): BroadcastRelay => ({
  ...live(token),
  deadline: 1,
  attempt,
})

/** The request a broadcast reports for `token`, as the one after `attempt` unrun ones. */
const asked = (token: Address, attempt = 0) => ({
  token,
  requestId: expect.stringMatching(/^0x[0-9a-f]{64}$/),
  deadline: REGISTERED_RELAY_DEADLINE,
  attempt,
})
const WAITS_ON_RELAY = { deferred: { until: expect.any(Number), wait: "relay" } }

/** The session owing the broadcast of an address of `set` that holds `held`. */
async function owing(held: Address[], set: SipaGeneration = TUPLE) {
  const l1 = relayL1(ADDRESS)
  for (const token of held) l1.held.add(token)
  let spendable = RAIL.allowance
  const { wallet, sent } = relayWallet(allowanceReads(() => spendable))
  const session = openTestSession({
    config: { ...defaultConfig, l1ChainId: 1 },
    sipaKeys: { recipient: USER, account: { getAddress: () => USER } },
    sipaDiscovery: {},
    backupRotations: testRotations(),
    contractService: relayContracts,
    sponsors: { context: async () => RAIL },
  })
  assignReads(session.page.chain, {
    oxideTuple: () => TUPLE,
    sipaDeploymentTable: () => feeRowTable(TUPLE, ["deposit"]),
    ...l1Reads(l1.client),
  })
  await seedSipaDeposit({
    sipaAddress: ADDRESS,
    phase: "sweeping",
    recipientL2Address: USER.toString(),
    messageSecret: SALT,
    recipientHash: RECIPIENT_HASH,
    recoveryAddress: "",
    l1ChainId: 1,
    networkId: "0xnet",
    tokenAddress: TUPLE.portal,
    amountAtomic: "5000000000000000000",
    tokenSymbol: "DAI",
    startTime: 1,
    origin: {
      protocol: "factory",
      sipaFactory: set.depositSIPAFactory,
      implementation: IMPLEMENTATION,
      intentHash: INTENT.intentHash,
      resweepable: true,
      recoveryAccount: `0x${"4e".repeat(20)}`,
      recoveryCommitment: COMMITMENT,
      accountFactory: `0x${"af".repeat(20)}`,
      forwardingTable: set.forwardingTable,
    },
  } as SipaDepositFields)
  const reported: {
    txHash: string
    tokens: readonly Address[]
    relays: readonly BroadcastRelay[] | undefined
  }[] = []
  const executor = slotExecutor(wallet, session)
  return {
    l1,
    /** Leaves `left` of the account's allowance, in AZTEC base units. */
    leaveAllowance: (left: bigint) => {
      spendable = left
    },
    /** Each batch the wallet took, decoded. */
    batches: () => sent.map(sentBatch),
    reported,
    landed: (relays?: BroadcastRelay[]) => executor.landed(job(relays)),
    send: (relays?: BroadcastRelay[]) =>
      executor.send(job(relays), {
        onTxHash: async (txHash, tokens, sentRelays) => {
          reported.push({ txHash, tokens, relays: sentRelays })
        },
      }),
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await closeTestSession()
})

describe("a deposit address's send", () => {
  it("carries the event and one relay per held token, and reports their requests", async () => {
    const { send, batches, reported } = await owing([DAI, USDC])

    expect(await send()).toBe(TX_HASH)

    const [batch] = batches()
    expect(batch).toMatchObject({ entrypoint: "sponsor", user: USER.toString() })
    expect(batch!.calls.map(({ name }) => name)).toEqual([
      "notify_sipa_recipient",
      "relay",
      "relay",
    ])
    expect(batch!.calls[0]).toMatchObject({
      to: TUPLE.l2Token,
      args: {
        recipient: USER.toString(),
        shared_secret_salt: BigInt(SALT),
        resweepable: true,
        intent_hash_hi: BigInt(INTENT.intentHash) >> 128n,
        intent_hash_lo: BigInt(INTENT.intentHash) & ((1n << 128n) - 1n),
      },
    })
    expect(batch!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 325_000n, deadline: REGISTERED_RELAY_DEADLINE },
      { ...(await sweepOf(USDC)), gasLimit: 435_000n, deadline: REGISTERED_RELAY_DEADLINE },
    ])
    expect(reported).toEqual([
      {
        txHash: TX_HASH,
        tokens: [DAI, USDC],
        relays: [asked(DAI), asked(USDC)],
      },
    ])
  })

  it("asks for the sweeps the allowance covers, and leaves the rest to a later broadcast", async () => {
    const { l1, leaveAllowance, send, batches, reported } = await owing([DAI])
    await send()
    leaveAllowance(BATCH_FEE_ROOM + batches()[0]!.charge)
    l1.held.add(USDC)

    expect(await send()).toBe(TX_HASH)

    expect(batches()[1]!.relays).toMatchObject([{ gasLimit: 325_000n }])
    expect(reported[1]).toMatchObject({ tokens: [DAI], relays: [asked(DAI)] })
  })

  it("sends nothing while the allowance covers no sweep", async () => {
    const { leaveAllowance, send, batches } = await owing([DAI, USDC])
    leaveAllowance(BATCH_FEE_ROOM)

    await expect(send()).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
    expect(batches()).toEqual([])
  })

  it("never lowers a sweep's public price to fit what the account has left", async () => {
    const { leaveAllowance, send, batches } = await owing([DAI])
    await send()
    const [full] = batches()
    leaveAllowance(BATCH_FEE_ROOM + full!.charge - 1n)

    await expect(send()).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
    expect(batches()).toHaveLength(1)
  })

  it("asks only for the tokens with no open request", async () => {
    const { send, batches, reported } = await owing([DAI, USDC])

    expect(await send([live(DAI)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toEqual([
      { ...(await sweepOf(USDC)), gasLimit: 435_000n, deadline: REGISTERED_RELAY_DEADLINE },
    ])
    expect(reported[0]).toMatchObject({ tokens: [USDC], relays: [{ token: USDC, attempt: 0 }] })
  })

  it("waits while every held token has an awaited request", async () => {
    const { send, batches } = await owing([DAI])

    expect(await send([live(DAI)])).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
  })

  it.each<[string, Address[], SipaGeneration]>([
    ["for its token", [DAI], TUPLE],
    ["that deploys the address, for its other token", [DAI, USDC], EARLIER],
  ])(
    "waits for a request L1 can still run %s, on a device whose clock is hours ahead",
    async (_, held, set) => {
      const { landed, send, batches } = await owing(held, set)
      vi.spyOn(Date, "now").mockReturnValue((REGISTERED_RELAY_DEADLINE + 10_800) * 1000)

      expect(await landed([live(DAI)])).toBe(held.length === 1)
      expect(await send([live(DAI)])).toEqual(WAITS_ON_RELAY)
      expect(batches()).toEqual([])
    },
  )

  it("asks an expired request again as the next attempt, with a quarter more gas each", async () => {
    const { send, batches, reported } = await owing([DAI])

    expect(await send([expired(DAI, 1)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toEqual([
      { ...(await sweepOf(DAI)), gasLimit: 487_500n, deadline: REGISTERED_RELAY_DEADLINE },
    ])
    expect(reported[0]!.relays).toEqual([asked(DAI, 2)])
  })

  it("retires an address whose funds left, sending nothing", async () => {
    const { send, batches } = await owing([])

    await expect(send()).rejects.toMatchObject({ code: "deposit.addressRetired" })
    expect(batches()).toEqual([])
  })
})

describe("a deposit address of an earlier set, whose factory has no deployAndSweep", () => {
  it("asks one batch, which deploys the address and sweeps one token", async () => {
    const { send, batches, reported } = await owing([DAI, USDC], EARLIER)

    expect(await send()).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([
      { to: MULTICALL3_ADDRESS.toLowerCase(), selector: AGGREGATE3, gasLimit: 355_000n },
    ])
    expect(reported[0]).toMatchObject({ tokens: [DAI], relays: [{ token: DAI, attempt: 0 }] })
  })

  it("waits for its other tokens while the batch that deploys it is awaited", async () => {
    const { send, batches } = await owing([DAI, USDC], EARLIER)

    expect(await send([live(DAI)])).toEqual(WAITS_ON_RELAY)
    expect(batches()).toEqual([])
  })

  it("asks for its other tokens once it has code", async () => {
    const { l1, send, batches, reported } = await owing([DAI, USDC], EARLIER)
    l1.deployed = true

    expect(await send([live(DAI)])).toBe(TX_HASH)

    expect(batches()[0]!.relays).toMatchObject([
      { to: MULTICALL3_ADDRESS.toLowerCase(), selector: AGGREGATE3, gasLimit: 395_000n },
    ])
    expect(reported[0]).toMatchObject({ tokens: [USDC], relays: [{ token: USDC, attempt: 0 }] })
  })
})

describe("a deposit address's landing without its event", () => {
  it.each<[string, Address[], BroadcastRelay[] | undefined, boolean]>([
    ["holds while every held token has an awaited request", [DAI], [live(DAI)], true],
    ["is owed again while a held token has no request", [DAI, USDC], [live(DAI)], false],
    ["never holds for a job that keeps no requests", [], undefined, false],
  ])("%s", async (_, held, relays, covered) => {
    const { landed } = await owing(held)

    expect(await landed(relays)).toBe(covered)
  })
})
