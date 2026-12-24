/**
 * The deposit screen's registration target and the owed registration decide on one clock, the
 * **Page**'s wall clock: between a quote's deadline and the clock's next tick the screen still asks
 * for the deposit at the address it shows, and on the tick both stop. An address withheld until its
 * broadcast lands is still the target, withheld, never a case for the pending step's check. So is
 * one the deployment is not known to mint.
 */
import { describe, expect, it, vi } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import type { OxideEnvTuple, RegistrationSchedule } from "@obsidion/core/types"
import {
  createIdentity,
  createRegistrations,
  createSipaDeposits,
  createWithdrawals,
  encodeRecord,
  memoryBackend,
  memoryStore,
  openDatabase,
  queries,
  registrationAsk,
  registrationId,
  sipaDepositId,
  type BroadcastState,
  type Page,
  type PendingRegistrationRecord,
  type WalletIdentity,
} from "@obsidion/front-core/headless"
import {
  owedRegistrationStore,
  selectDepositEntry,
} from "../../../src/flows/registration/owedRegistration"
import { registrationDepositTarget } from "../../../src/flows/registration/registrationDepositTarget"
import type { AdmissionRules } from "../../../src/registration/admission"
import { signedWithoutSchedule } from "../../../src/registration/registrationAsk"

const DEADLINE = 1_800_000_000
const SIPA = "0x00000000000000000000000000000000000000c3"
const FACTORY = "0x00000000000000000000000000000000000000Fa"
const EARLIER_FACTORY = "0x00000000000000000000000000000000000000eb"
/** A deployment whose table keys its registration rows by `FACTORY`. */
const DEPLOYMENT = { registrationSIPAFactory: FACTORY } as OxideEnvTuple
const record = {
  account: "0x00000000000000000000000000000000000000aa",
  sipaAddress: SIPA,
  nameHash: `0x${"77".repeat(32)}`,
  l2Address: `0x${"cd".repeat(32)}`,
  r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
  credentialId: "Y3JlZC1pZC0wMDE",
  tag: "alice",
  l1ChainId: 11155111,
  depositToken: `0x${"bb".repeat(20)}`,
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 1_700_000_000_000,
  terms: { deadline: DEADLINE, fee: "1", minDeposit: "5" },
} as PendingRegistrationRecord

const unused = () => {
  throw new Error("no sweep here converts units")
}
const rules: AdmissionRules = {
  askedTotal: (kind) => (kind === "earned_tag" ? 10n : 20n),
  askOverrideName: (kind) => kind,
  registrationFloor: ({ min, fee }) => min + fee,
  parseUnits: unused,
  formatUnits: unused,
}

/**
 * The address's record on the deposit rail, holding the registration's broadcast job at `state`,
 * and naming `sipaFactory` as what minted the address when one is given.
 */
const rail = (state: BroadcastState, sipaFactory?: string) =>
  encodeRecord({
    sipaAddress: SIPA,
    phase: "resolved",
    networkId: "0xnet",
    amount: "0",
    startTime: 1,
    ...(sipaFactory && { origin: { protocol: "factory", sipaFactory } }),
    broadcast: {
      kind: "registration",
      source: { type: "registration", account: record.account },
      state,
      createdAt: 1,
      failures: 0,
    },
  })

/**
 * One owed registration whose quote lapsed a second ago, on a wall clock that last ticked before
 * it, in a page that reads `deployment`.
 */
async function world(
  over: Partial<PendingRegistrationRecord> = {},
  deployment: () => Promise<OxideEnvTuple> = async () => DEPLOYMENT,
) {
  const root = openDatabase(memoryBackend())
  const db = root.scoped("webwallet.ns.")
  const now = () => DEADLINE * 1000 + 1_000
  const sipaDeposits = createSipaDeposits({ db, account: true, now })
  const withdrawals = createWithdrawals({ db, now })
  const registrations = createRegistrations({
    db,
    legacy: root,
    deposits: sipaDeposits,
    account: true,
    now,
  })
  const identity = createIdentity({ db, legacy: root, opened: () => undefined })
  await Promise.all([registrations.ready, identity.ready, sipaDeposits.ready])
  const own: WalletIdentity = { handle: record.tag, address: record.l2Address, claimedAt: 1 }
  await db.write(async (w) => {
    w.put(
      `acct/registrations/${registrationId(record.sipaAddress)}`,
      encodeRecord({ ...record, ...over }),
    )
    w.put("acct/identity/current", encodeRecord(own))
  })
  const unsubscribe = withdrawals.list.subscribe(() => {})
  await withdrawals.all()
  const wallClock = memoryStore(DEADLINE * 1000 - 29_000)
  const query = queries({ pace: createPace(), visible: memoryStore(true).readonly, now })
  const page = {
    wallClock: wallClock.readonly,
    platform: { registrationAsks: { admissionRules: rules } } as Page["platform"],
    chain: { oxideTuple: query<[], OxideEnvTuple>("oxideTuple", { load: deployment })() },
  }
  const facts = registrationAsk({
    registrations,
    identity,
    sipaDeposits,
    wallClock: wallClock.readonly,
    registrationSchedule: query<[], RegistrationSchedule | null>("registrationSchedule", {
      load: async () => null,
      stale: 0,
    })(),
    readsSchedule: signedWithoutSchedule,
    railWatch: memoryStore(undefined).readonly,
  })
  const owed = owedRegistrationStore({
    registrations,
    identity,
    sipaDeposits,
    withdrawals,
    registrationRecovery: { refunded: () => false },
    page,
  })
  const target = registrationDepositTarget({
    registrationAsk: facts,
    owedRegistration: owed,
    identity,
    sipaDeposits,
    page,
  })
  return { db, owed, target, wallClock, unsubscribe }
}

describe("registrationDepositTarget", () => {
  it("holds no target past its quote's deadline, yet keeps it the deposit screen's to sign again", async () => {
    const { owed, target, wallClock, unsubscribe } = await world()
    expect(owed.get()).toMatchObject({ record: { sipaAddress: SIPA }, needsCheck: false })
    expect(target.get()?.address.address).toBe(SIPA)
    wallClock.set(DEADLINE * 1000 + 1_000)
    expect(owed.get()).toMatchObject({ needsCheck: false })
    expect(target.get()).toBeUndefined()
    unsubscribe()
  })

  it("offers a withheld address as the target, withheld until its broadcast lands", async () => {
    const { db, owed, target, unsubscribe } = await world()
    const job = (state: BroadcastState) =>
      db.write(async (w) => w.put(`acct/sipaDeposits/${sipaDepositId(SIPA)}`, rail(state)))
    await job("queued")
    expect(owed.get()).toMatchObject({ needsCheck: false })
    expect(target.get()?.address).toMatchObject({ address: SIPA, withheld: true })
    await job("landed")
    expect(target.get()?.address).toMatchObject({ address: SIPA, withheld: false })
    unsubscribe()
  })

  it("withholds an address the deployment is not known to mint, though its broadcast landed", async () => {
    let read = (_: OxideEnvTuple) => {}
    const { db, target, unsubscribe } = await world(
      {},
      () => new Promise<OxideEnvTuple>((resolve) => (read = resolve)),
    )
    const mintedBy = (sipaFactory: string) =>
      db.write(async (w) =>
        w.put(`acct/sipaDeposits/${sipaDepositId(SIPA)}`, rail("landed", sipaFactory)),
      )
    const unwatch = target.subscribe(() => {})
    await mintedBy(FACTORY.toLowerCase())
    // Until the deployment is read, nothing says its factory minted the address.
    expect(target.get()?.address).toMatchObject({ address: SIPA, withheld: true })
    read(DEPLOYMENT)
    await vi.waitFor(() => expect(target.get()?.address).toMatchObject({ withheld: false }))
    await mintedBy(EARLIER_FACTORY)
    expect(target.get()?.address).toMatchObject({ address: SIPA, withheld: true })
    unwatch()
    unsubscribe()
  })

  it("keeps a paused registration the deposit sheet's, paused, with no ask", async () => {
    const { owed, target, unsubscribe } = await world({ terms: { deadline: DEADLINE } })
    // The deployment's schedule is read only while a surface watches the target.
    const unwatch = target.subscribe(() => {})
    await vi.waitFor(() => expect(target.get()?.address).toMatchObject({ paused: true }))
    const owing = owed.get()
    expect(owing).toMatchObject({ needsCheck: false })
    expect(selectDepositEntry(owing, owing!.record, true)).toBe(true)
    expect(target.get()).toMatchObject({ address: { address: SIPA }, ask: undefined })
    unwatch()
    unsubscribe()
  })
})
