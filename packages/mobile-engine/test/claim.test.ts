// The sign-up's ports for a registration's broadcast: the records it reads, the account it sends
// from and re-signs with, and the NameClaims it caches a claim in.
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  broadcastJob,
  createCatchUp,
  createMilestones,
  createNameClaims,
  createOperations,
  createProver,
  createSipaDeposits,
  createTurn,
  fixed,
  memoryBackend,
  memoryStore,
  openDatabase,
  oweRegistrationBroadcast,
  queries,
  startRuntime,
  type PendingRegistrationRecord,
  type RecordSet,
  type RegistrationBroadcastPayload,
  type RegistrationEnvRead,
  type RegistrationStore,
  type Runtime,
} from "@obsidion/front-core"
import { createPace } from "@obsidion/core/cadence"
import type { ContractService, ObsidionAccount, ObsidionWallet, TokenService } from "@obsidion/sdk"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { RegistrationPorts } from "../src/app/broadcasts"
import { openClaims } from "../src/app/claim"
import { openAccountSipa, type AccountSipaDeps } from "../src/app/sipa"

const ADDRESS = `0x${"cd".repeat(32)}`
const PUBKEY = `0x${"0a".repeat(32)}${"0b".repeat(32)}`
const CREDENTIAL = "credential-id"
const l1Address = (byte: string) => `0x${byte.repeat(20)}`
const ENV: RegistrationEnvRead = {
  tuple: {
    registry: l1Address("11"),
    forwardingTable: l1Address("12"),
    token: l1Address("13"),
    feeToken: l1Address("14"),
    sipaFactory: l1Address("15"),
  } as OxideEnvTuple,
  env: {} as RegistrationEnvRead["env"],
  publicClient: {} as RegistrationEnvRead["publicClient"],
}
const RECORD = { sipaAddress: l1Address("c3"), l2Address: ADDRESS } as PendingRegistrationRecord

/** The sign-up's claim over a registration view the test sets, and its ports. */
function claims(view: RecordSet<PendingRegistrationRecord>) {
  const db = openDatabase(memoryBackend())
  const now = Date.now
  const pace = createPace()
  const query = queries({ pace, visible: memoryStore(true), now })
  const account = {
    getAddress: () => ({ toString: () => ADDRESS }),
    getCompleteAddress: () => Promise.resolve({ toString: () => ADDRESS }),
    getAuthProvider: () => ({}),
  } as unknown as ObsidionAccount
  const secretKey = new Fr(7n)
  const nameClaims = createNameClaims({ db })
  const registrations = { view: memoryStore(view) } as unknown as RegistrationStore
  const deposits = createSipaDeposits({ db, now, account: true })
  const opened = openClaims({
    registrations,
    nameClaims,
    turn: createTurn(),
    deposits,
    page: {
      config: { accountServiceUrl: "https://account-service.test", accountServiceTestMode: false },
      chain: {
        oxideTuple: query<[], OxideEnvTuple>("oxideTuple", {
          load: () => Promise.resolve(ENV.tuple),
        })(),
        oxideEnv: query<[], RegistrationEnvRead>("oxideEnv", {
          load: () => Promise.resolve(ENV),
        })(),
      },
    },
    networkId: "0x01",
    account,
    secretKey,
    pubkeyHex: PUBKEY,
    credentialId: CREDENTIAL,
    wakeBroadcasts: () => undefined,
  })
  return { ...opened, account, secretKey, nameClaims, registrations, db, deposits, query, now }
}

describe("the sign-up's registration ports", () => {
  it.each([
    { name: "before they load", view: { records: [RECORD], loaded: false, failed: false } },
    { name: "once their read failed", view: { records: [RECORD], loaded: false, failed: true } },
  ])("refuses the records $name", ({ view }) => {
    expect(() => claims(view).ports.records()).toThrow(
      expect.objectContaining({ code: "wallet.notReady" }),
    )
  })

  it("reads the records once they load", () => {
    expect(claims({ records: [RECORD], loaded: true, failed: false }).ports.records()).toEqual([
      RECORD,
    ])
  })

  it("sends from the account, and re-signs with its master key and passkey", async () => {
    const page = claims({ records: [RECORD], loaded: true, failed: false })
    const unlocked = await page.ports.unlocked()
    expect(unlocked?.account).toBe(page.account)
    const signDeps = await unlocked!.signDeps(RECORD)
    expect(signDeps.masterSecret).toBe(page.secretKey)
    expect(signDeps.credentialId).toBe(CREDENTIAL)
    expect(signDeps.r1Key).toEqual({ qx: `0x${"0a".repeat(32)}`, qy: `0x${"0b".repeat(32)}` })
  })

  it("caches a broadcast's claim in the sign-up's own NameClaims and records", () => {
    const page = claims({ records: [], loaded: true, failed: false })
    expect(page.ports.nameClaims).toBe(page.nameClaims)
    expect(page.ports.registrations).toBe(page.registrations)
  })
})

const runtimes: Runtime[] = []
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.stop()
})

const SIPA = RECORD.sipaAddress.toLowerCase()
const CLAIMED = {
  ...RECORD,
  account: ADDRESS,
  tag: "alice",
  phase: "awaiting_deposit",
  broadcast: false,
} as PendingRegistrationRecord
/** A payload whose claim lapsed, so a send that picked it first would re-sign. */
const LAPSED = {
  domainAuth: { deadline: 0n },
  signedTerms: { deadline: 0n },
} as unknown as RegistrationBroadcastPayload
const noRail = new Error("no rail in this test")

/**
 * The account's SIPA over the sign-up's deposits, as the account opens it, with the ports handed
 * over when given. Its rail's ClaimFPC cannot be read, so no rail sponsors a send.
 */
function accountSipa(signUp: ReturnType<typeof claims>, registration?: RegistrationPorts) {
  const { db, deposits, now } = signUp
  const catchUp = createCatchUp()
  const page = {
    config: { l1ChainId: 1 },
    chain: { oxideTuple: { read: () => Promise.resolve({ ensDomain: "zk.money" }) } },
    client: () => ({}),
  } as unknown as AccountSipaDeps["page"]
  let runtime!: Runtime
  const sipa = openAccountSipa({
    page,
    wallet: fixed("wallet", {} as ObsidionWallet),
    discovery: (() => {
      throw new Error("no discovery in this test")
    }) as unknown as AccountSipaDeps["discovery"],
    account: signUp.account,
    msk: signUp.secretKey,
    token: {} as TokenService,
    tokenFor: () => Promise.reject(new Error("no sweep in this test")),
    query: signUp.query,
    store: deposits,
    db,
    milestones: createMilestones({ catchUp, sinceLoad: () => 0 }),
    catchUp,
    visible: memoryStore(true).readonly,
    refreshBalance: () => Promise.resolve(),
    wake: (task) => runtime.wake(task),
    chain: {} as AccountSipaDeps["chain"],
    contracts: fixed("contracts", {} as ContractService),
    operations: createOperations({ db, now }),
    prover: createProver({ now }),
    sponsor: () => Promise.reject(new Error("no address of the account's own in this test")),
    rail: {
      contractService: { getContractRecord: () => Promise.reject(noRail) },
    } as unknown as AccountSipaDeps["rail"],
    subscriptionChecks: { landed() {} },
    ...(registration && { registration }),
    now,
  })
  const broadcasts = sipa.tasks.find((task) => task.name === "sipaBroadcasts")!
  runtime = startRuntime([broadcasts], {
    db: openDatabase(memoryBackend()),
    milestones: { after: () => Promise.resolve(true), reached: () => true },
    visible: memoryStore(true).readonly,
    pace: createPace(),
    now,
    sinceLoad: () => 0,
  })
  runtimes.push(runtime)
  return {
    run: () => runtime.wake(broadcasts),
    job: () => broadcastJob(deposits.view.get().records, SIPA),
  }
}

describe("the account's SIPA over the sign-up's ports", () => {
  /** The claim's own step: it owes the address's broadcast with the payload it signed. */
  const claimed = (signUp: ReturnType<typeof claims>) =>
    oweRegistrationBroadcast(
      { registrationPayloads: signUp.ports.registrationPayloads, sipaDeposits: signUp.deposits },
      () => undefined,
      CLAIMED,
      { payload: LAPSED },
    )

  it("asks the account's rail before it re-signs a claimed address's lapsed claim", async () => {
    const signUp = claims({ records: [CLAIMED], loaded: true, failed: false })
    const resumeDeps = vi.fn(() => Promise.reject(new Error("no rebuild in this test")))
    const sipa = accountSipa(signUp, { ...signUp.ports, resumeDeps, reportSchedule() {} })
    await claimed(signUp)
    await sipa.run()
    expect(sipa.job()?.failure).toEqual({ code: "deposit.broadcastFailed", detail: noRail.message })
    expect(signUp.ports.registrationPayloads.get(SIPA)).toBe(LAPSED)
    expect(resumeDeps).not.toHaveBeenCalled()
  })

  it("asks no rail while the sign-up hands no ports over", async () => {
    const signUp = claims({ records: [CLAIMED], loaded: true, failed: false })
    const sipa = accountSipa(signUp)
    await claimed(signUp)
    await sipa.run()
    expect(sipa.job()?.failure?.code).toBe("invariant")
    expect(signUp.ports.registrationPayloads.get(SIPA)).toBe(LAPSED)
  })
})
