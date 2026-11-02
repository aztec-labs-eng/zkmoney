/**
 * A funded address this device holds no broadcast for, owed again from its deposit record: the real
 * session store and executor, with fakes at the edges a test cannot run (the sponsorship, the chain
 * and the prover).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Address, type Hex } from "viem"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { buildDepositIntent } from "@obsidion/sdk"
import { OperationStore, broadcastJob, type BroadcastJobOf } from "@obsidion/front-core"
import { getConfig } from "../../../src/config/env"
import { primeOxideTuple } from "../../../src/config/oxideTuple"
import {
  oweRepublish,
  recordExecutor,
  slotExecutor,
} from "../../../src/features/broadcasts/slotExecutor"
import { closeSession, session } from "../../../src/platform/session"
import { seedBootConfig } from "../../support/seedBootConfig"
import { openTestSession } from "../../support/session"
import { seedSipaDeposit } from "../../support/sipaDeposits"

const h = vi.hoisted(() => ({
  events: vi.fn(),
  derive: vi.fn(),
  predicted: undefined as string | undefined,
  recipients: [] as string[],
}))

vi.mock("../../../src/config/classArtifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/config/classArtifacts")>()),
  getWebOxideToken: async () => ({}),
}))
vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  fetchSipaEvents: h.events,
  ContractService: { getInstance: () => ({}) },
  buildSipaSweepBroadcasts: (
    _token: unknown,
    _broadcaster: unknown,
    args: { recipient: unknown },
  ) => {
    h.recipients.push(String(args.recipient))
    return [{ request: async () => ({ calls: ["sweep"] }) }]
  },
  buildClaimSponsorPayload: async (common: unknown) => ({ common }),
  claimFpcSponsoredFee: () => ({}),
}))
vi.mock("../../../src/features/onboarding/claimSponsorship", () => ({
  claimSponsorContext: async () => ({ fpcAddress: "fpc", fpcArtifact: {}, railId: 1, policy: {} }),
  noteSubscribed: () => {},
}))
vi.mock("../../../src/features/fees/fpcRefuel", () => ({ maybeRefuelFpc: () => {} }))
vi.mock("../../../src/features/deposit/sipaSweep", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/deposit/sipaSweep")>()),
  readSipaDeployed: async () => true,
}))
vi.mock("../../../src/features/deposit/sipaSweepRoutes", () => ({
  getSipaSweepRoutes: async () => [],
}))
vi.mock("../../../src/features/deposit/sipaPredict", () => ({
  predictSipaCandidate: async () => h.predicted,
}))
vi.mock("../../../src/features/deposit/sipaAddresses", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/features/deposit/sipaAddresses")>()),
  deriveSipa: h.derive,
}))

const TUPLE = {
  portal: "0x00000000000000000000000000000000000000a0",
  forwardingTable: "0x00000000000000000000000000000000000000fb",
  accountFactory: "0x00000000000000000000000000000000000000af",
  sipaFactory: "0x00000000000000000000000000000000000000fa",
  operationExecutor: "0x00000000000000000000000000000000000000fe",
  token: "0x00000000000000000000000000000000000000d4",
  l2Token: `0x${"01".repeat(32)}`,
  rollupVersion: "7",
} as OxideEnvTuple
const SESSION = `0x${"0e".repeat(32)}`
const PREVIOUS = `0x${"0d".repeat(32)}`
const SALT = `0x${"03".repeat(32)}`
const IMPL = getAddress(`0x${"11".repeat(20)}`)
const COMMITMENT = `0x${"44".repeat(32)}` as Hex
const INTENT = buildDepositIntent({ implementation: IMPL, recipientCommitment: COMMITMENT })
/** The L2 block the new funds were seen at: only a broadcast mined from here on lands. */
const BLOCK = 40
const sipa = (n: number) => `0x${(0xf00 + n).toString(16).padStart(40, "0")}` as Address

const sent: { recipient: string; payer: string; sendMessagesAs: string; scopes: string[] }[] = []
const wallet = {
  networkId: "0xnet",
  sendTx: async (
    payload: { common: { user: unknown } },
    opts: { sendMessagesAs: unknown; additionalScopes: unknown[] },
  ) => {
    sent.push({
      recipient: h.recipients.at(-1)!,
      payer: String(payload.common.user),
      sendMessagesAs: String(opts.sendMessagesAs),
      scopes: opts.additionalScopes.map(String),
    })
    return { receipt: { txHash: { toString: () => `0x${"0b".repeat(32)}` } } }
  },
} as never

/** A swept deposit address of `recipient`'s, as a scan that found it records one. */
async function recorded(address: Address, recipient: string, intentHash = INTENT.intentHash) {
  await seedSipaDeposit({
    sipaAddress: address,
    phase: "sweeping",
    recipientL2Address: recipient,
    messageSecret: SALT,
    recipientHash: COMMITMENT,
    recoveryAddress: "",
    origin: {
      protocol: "legacy-eoa",
      sipaFactory: TUPLE.sipaFactory,
      implementation: IMPL,
      intentHash,
      rollupVersion: "7",
      resweepable: true,
      recoveryAddress: getAddress(`0x${"55".repeat(20)}`),
    },
    l1ChainId: 31337,
    networkId: "0xnet",
    tokenAddress: TUPLE.token,
    amount: "5",
    tokenSymbol: "DAI",
    startTime: 1,
  } as never)
  h.predicted = address
}

/** `recipient` holds the address's first broadcast, mined before `BLOCK`, and any sent since. */
const eventsOf = (recipient: string) =>
  h.events.mockImplementation(
    async (_wallet: unknown, _token: unknown, to: unknown, range?: { fromBlock: number }) =>
      String(to) === recipient && (range === undefined || sent.length > 0)
        ? [{ sharedSecretSalt: { toString: () => SALT } }]
        : [],
  )

const jobAt = (address: Address) => broadcastJob(session().sipaDeposits.view.get().records, address)

/** Runs the record job at `address` as the broadcasts task does: asks the chain, then sends. */
async function runRecordJob(address: Address) {
  const job = jobAt(address) as BroadcastJobOf<"record">
  const executor = recordExecutor(wallet)
  expect(await executor.landed(job)).toBe(false)
  await executor.send(job, { onTxHash: async () => {} })
  expect(await executor.landed(job)).toBe(true)
}

beforeEach(async () => {
  await seedBootConfig()
  primeOxideTuple(getConfig(), TUPLE)
  OperationStore.reset()
  openTestSession({
    sipaKeys: { recipient: AztecAddress.fromStringUnsafe(SESSION), account: {} },
    sipaDiscovery: { broadcaster: {} },
  })
  sent.length = 0
  h.recipients.length = 0
  h.derive.mockReset()
  h.events.mockReset()
})

afterEach(() => closeSession())

describe("an address paid again on a device that never broadcast it", () => {
  it("is owed from its record and lands only on a broadcast mined since the funds were seen", async () => {
    await recorded(sipa(1), SESSION)
    eventsOf(SESSION)

    expect(await oweRepublish(session().sipaDeposits, sipa(1), BLOCK)).toBe(true)
    expect(jobAt(sipa(1))).toMatchObject({
      kind: "deposit",
      source: { type: "record" },
      state: "queued",
      republishSince: BLOCK,
      fundedAt: expect.any(Number),
    })
    await runRecordJob(sipa(1))

    expect(sent).toEqual([
      { recipient: SESSION, payer: SESSION, sendMessagesAs: SESSION, scopes: [SESSION] },
    ])
    expect(h.events.mock.calls.every(([, , , range]) => range?.fromBlock === BLOCK)).toBe(true)
    expect(h.derive).not.toHaveBeenCalled()
  })

  it("publishes a previous account's address to that account, paid by the session's note", async () => {
    await recorded(sipa(2), PREVIOUS)
    eventsOf(PREVIOUS)

    expect(await oweRepublish(session().sipaDeposits, sipa(2), BLOCK)).toBe(true)
    await runRecordJob(sipa(2))

    expect(sent).toEqual([
      {
        recipient: PREVIOUS,
        payer: SESSION,
        sendMessagesAs: PREVIOUS,
        scopes: [SESSION, PREVIOUS],
      },
    ])
  })

  it("owes nothing when the record's intent does not hash to what the address commits to", async () => {
    await recorded(sipa(3), SESSION, `0x${"99".repeat(32)}`)

    expect(await oweRepublish(session().sipaDeposits, sipa(3), BLOCK)).toBe(false)
    expect(jobAt(sipa(3))).toBeUndefined()
  })

  it("owes nothing when the record's args deploy another address", async () => {
    await recorded(sipa(4), SESSION)
    h.predicted = sipa(5)

    expect(await oweRepublish(session().sipaDeposits, sipa(4), BLOCK)).toBe(false)
    expect(jobAt(sipa(4))).toBeUndefined()
  })
})

describe("an address with a broadcast on its record", () => {
  it("moves a broadcast still owed to the front instead of owing another", async () => {
    await recorded(sipa(6), SESSION)
    const { sipaDeposits } = session()
    await sipaDeposits.oweBroadcast(sipa(6), { kind: "deposit", source: { type: "slot" } })
    await sipaDeposits.apply(sipa(6), {
      type: "broadcastFailed",
      failure: { code: "deposit.broadcastFailed" },
      at: Date.now(),
    })

    expect(await oweRepublish(sipaDeposits, sipa(6), BLOCK)).toBe(true)
    const job = jobAt(sipa(6))
    expect(job).toMatchObject({
      source: { type: "slot" },
      state: "queued",
      fundedAt: expect.any(Number),
    })
    expect(job?.retryAt).toBeUndefined()
  })

  it("reopens a landed one from the block the funds were seen at", async () => {
    await recorded(sipa(7), SESSION)
    const { sipaDeposits } = session()
    await sipaDeposits.oweBroadcast(sipa(7), { kind: "deposit", source: { type: "slot" } })
    await sipaDeposits.apply(sipa(7), { type: "broadcastLanded" })

    expect(await oweRepublish(sipaDeposits, sipa(7), BLOCK)).toBe(true)
    const job = jobAt(sipa(7))!
    expect(job).toMatchObject({ source: { type: "slot" }, state: "queued", republishSince: BLOCK })
    eventsOf(SESSION)
    expect(await slotExecutor(wallet).landed(job as BroadcastJobOf<"slot">)).toBe(false)
  })
})
