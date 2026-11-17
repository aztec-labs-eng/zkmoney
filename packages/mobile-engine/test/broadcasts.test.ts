import { createPace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import {
  broadcastJob,
  createOperations,
  createProver,
  createSipaDeposits,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  type BroadcastExecutor,
  type BroadcastJobOf,
  type BroadcastTxState,
  type PendingRegistrationRecord,
  type RegistrationBroadcastPayload,
  type Runtime,
  type Task,
} from "@obsidion/front-core"
import type {
  ClaimSponsorContext,
  ContractService,
  ObsidionAccount,
  ObsidionWallet,
} from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  openAccountBroadcasts,
  registrationDeps,
  type AccountBroadcastsDeps,
  type RegistrationChain,
  type RegistrationPorts,
} from "../src/app/broadcasts"

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}`
const L2 = "0x00000000000000000000000000000000000000000000000000000000000000aa"

const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

/** The account's broadcasts over a fresh database, with a chain that includes whatever is sent. */
function account(opts: Pick<AccountBroadcastsDeps, "registration"> = {}) {
  let clock = 1_000_000
  const now = () => clock
  const db = openDatabase(memoryBackend())
  const store = createSipaDeposits({ db, account: true, now })
  const operations = createOperations({ db, now })
  const prover = createProver({ now })
  const chain = new Map<string, BroadcastTxState>()
  const sent: string[] = []
  const slot: BroadcastExecutor<BroadcastJobOf<"slot">> = {
    landed: () => Promise.resolve(false),
    async send(job, attempt) {
      const txHash = `0x${job.address.slice(-4)}`
      sent.push(job.address)
      await attempt.onTxHash(txHash)
      chain.set(txHash, "included")
      return txHash
    },
  }
  const woken: Task[] = []
  let runtime!: Runtime
  const broadcasts = openAccountBroadcasts({
    wallet: fixed("wallet", {} as ObsidionWallet),
    db,
    store,
    operations,
    prover,
    slot: () => slot,
    ...opts,
    txState: (_, txHash) => Promise.resolve(chain.get(txHash) ?? "pending"),
    wake: (task) => {
      woken.push(task)
      return runtime.wake(task)
    },
    now,
  })
  runtime = startRuntime([broadcasts.task], {
    db: openDatabase(memoryBackend()),
    milestones: { after: () => Promise.resolve(true), reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now,
    sinceLoad: () => performance.now(),
  })
  runtimes.push(runtime)
  const job = (n: number) => broadcastJob(store.view.get().records, address(n))
  /** Runs the Task until the records stop changing. */
  const drain = async () => {
    for (let i = 0; i < 20; i++) {
      const before = JSON.stringify(store.view.get().records)
      clock += 60_000
      await runtime.wake(broadcasts.task)
      if (JSON.stringify(store.view.get().records) === before) return
    }
    throw new Error("the Task did not settle")
  }
  return { store, prover, sent, woken, broadcasts, job, drain }
}

const registrationRecord = (n: number) =>
  ({
    account: "0xacc",
    tag: "alice",
    l2Address: L2,
    sipaAddress: address(n),
    phase: "awaitingDeposit",
    broadcast: false,
  } as unknown as PendingRegistrationRecord)

/** The sign-up's ports, with one record and the payload its claim just signed. */
function signUp(n: number) {
  const far = BigInt(Math.floor(Date.now() / 1000) + 86_400)
  const payload = {
    domainAuth: { deadline: far },
    signedTerms: { deadline: far },
  } as unknown as RegistrationBroadcastPayload
  const broadcastSent = vi.fn(() => Promise.resolve())
  const nameClaims = { put: vi.fn(() => Promise.resolve()) }
  const sponsor = vi.fn((_account: ObsidionAccount, _rail: string) =>
    Promise.resolve({} as ClaimSponsorContext),
  )
  const ports: RegistrationPorts = {
    registrationPayloads: new Map([[address(n), payload]]),
    registrations: { broadcastSent } as unknown as RegistrationPorts["registrations"],
    records: () => [registrationRecord(n)],
    unlocked: () =>
      Promise.resolve({
        account: { getAddress: () => ({ toString: () => L2 }) } as unknown as ObsidionAccount,
        signDeps: () => Promise.reject(new Error("no re-sign while the payload holds")),
      }),
    resumeDeps: () => Promise.reject(new Error("no rebuild while the payload holds")),
    reportSchedule() {},
    nameClaims,
    sponsor,
  }
  return { ports, payload, broadcastSent, nameClaims, sponsor }
}

describe("openAccountBroadcasts", () => {
  it("publishes the account's own address through the slot executor and records it landed", async () => {
    const a = account()
    await a.store.oweBroadcast(address(1), { kind: "deposit", source: { type: "slot" } })
    await a.drain()
    expect(a.sent).toEqual([address(1)])
    expect(a.job(1)?.state).toBe("landed")
  })

  it("waits out the user's own transaction, and runs once the prover is free", async () => {
    const a = account()
    let done!: () => void
    const flow = a.prover.runUserFlow(() => new Promise<void>((resolve) => (done = resolve)))
    await a.store.oweBroadcast(address(1), { kind: "deposit", source: { type: "slot" } })
    await a.drain()
    expect(a.sent).toEqual([])
    const before = a.woken.length
    done()
    await flow
    await vi.waitFor(() => expect(a.sent).toEqual([address(1)]))
    expect(a.woken.length).toBeGreaterThan(before)
  })

  it("leaves a registration's address unsent until the sign-up fills its ports", async () => {
    const a = account()
    await a.store.oweBroadcast(address(2), {
      kind: "registration",
      source: { type: "registration", account: "0xacc" },
    })
    await a.drain()
    expect(a.sent).toEqual([])
    expect(a.job(2)?.state).toBe("queued")
  })

  it("publishes a registration's address with the payload the sign-up signed", async () => {
    const { ports, payload, broadcastSent } = signUp(2)
    const published: RegistrationBroadcastPayload[] = []
    const a = account({
      registration: () => ({
        ...ports,
        broadcastSeen: () => Promise.resolve(false),
        broadcaster: () =>
          Promise.resolve(async (signed, attempt) => {
            published.push(signed)
            await attempt?.onTxHash?.("0xfeed")
            return "0xfeed"
          }),
      }),
    })
    await a.store.oweBroadcast(address(2), {
      kind: "registration",
      source: { type: "registration", account: "0xacc" },
    })
    await a.drain()
    expect(published).toEqual([payload])
    expect(broadcastSent).toHaveBeenCalledWith(address(2))
    expect(ports.registrationPayloads.size).toBe(0)
  })

  it("stops following the prover once the account closes", async () => {
    const a = account()
    a.broadcasts.stop()
    const before = a.woken.length
    await a.prover.runUserFlow(() => Promise.resolve())
    expect(a.woken.length).toBe(before)
  })
})

describe("registrationDeps", () => {
  const noBridge = new Error("no bridge in this test")
  const signer = { getAddress: () => ({ toString: () => L2 }) } as unknown as ObsidionAccount
  /** A page whose fee token's bridge cannot be read, so a send stops before it builds a batch. */
  const chain = (store: RegistrationChain["store"]): RegistrationChain => ({
    store,
    page: {
      config: { l1ChainId: 1 },
      chain: {
        oxideTuple: { read: () => Promise.resolve({ ensDomain: "zk.money" }) },
        feeTokenBridgeTuple: { read: () => Promise.reject(noBridge) },
      },
      client: () => ({}),
    } as unknown as RegistrationChain["page"],
    contracts: fixed("contracts", {} as ContractService),
  })

  it("checks a registration's broadcast against the account's deposits", async () => {
    const { ports } = signUp(2)
    const store = { get: vi.fn(() => Promise.resolve(undefined)) }
    const deps = registrationDeps(ports, chain(store))({} as ObsidionWallet)
    await expect(deps.broadcastSeen(registrationRecord(2))).rejects.toBeInstanceOf(WalletError)
    expect(store.get).toHaveBeenCalledWith(address(2))
  })

  it("sends a registration's broadcast with the sign-up's NameClaims and sponsor", async () => {
    const { ports, payload, nameClaims, sponsor } = signUp(2)
    const sendTx = vi.fn()
    const store = { get: () => Promise.resolve(undefined) }
    const deps = registrationDeps(ports, chain(store))({ sendTx } as unknown as ObsidionWallet)
    const send = await deps.broadcaster(signer, "alice")
    await expect(send(payload)).rejects.toBe(noBridge)
    expect(nameClaims.put).toHaveBeenCalledWith(
      expect.objectContaining({ address: L2, handle: "alice" }),
    )
    expect(sponsor).toHaveBeenCalledWith(signer, "registration-broadcast")
    expect(sendTx).not.toHaveBeenCalled()
  })
})
