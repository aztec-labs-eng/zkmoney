import { getAddress, type Hash } from "viem"
import { beforeEach, describe, expect, it } from "vitest"
import { createPace } from "@obsidion/core/cadence"
import { VERIFIED_DONATION_RECIPIENTS } from "@obsidion/sdk"
import {
  UNLABELED_L1_NAME,
  createContacts,
  memoryBackend,
  memoryStore,
  openDatabase,
  startRuntime,
  upsertSavedL1WalletContact,
  type Contacts,
  type Loaded,
  type MoveRecord,
  type RecordSet,
  type SipaDeposit,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  l1HistoryContacts,
  selectL1HistoryContacts,
  type L1HistoryContactsDeps,
  type L1HistorySources,
} from "../../../src/flows/contacts/l1HistoryContacts"

const addr = (hex: string) => getAddress(`0x${hex.repeat(20)}`)
const hash = (hex: string) => `0x${hex.repeat(32)}` as Hash
const [WALLET, OTHER, SIPA, EXECUTOR, ACROSS] = ["11", "22", "33", "44", "55"].map(addr)
const [TX_A, TX_B] = ["aa", "bb"].map(hash)

const burn = (over: Partial<WithdrawalRecord> = {}) =>
  ({
    localId: "w-1",
    l2TxHash: TX_A,
    recipient: WALLET,
    recipientProvenance: "saved-recipient",
    phase: "done",
    startTime: 300,
    rebuilt: true,
    ...over,
  } as WithdrawalRecord)

const set = <T>(records: T[], failed = false): RecordSet<T> => ({ records, loaded: true, failed })
const loaded = <T>(records: T[]): Loaded<T> => ({ records, hydrated: true })
const sources = (over: Partial<L1HistorySources> = {}): L1HistorySources => ({
  withdrawals: loaded([burn()]),
  deposits: set([]),
  moves: set([]),
  ...over,
})

describe("selectL1HistoryContacts", () => {
  const burns = (...over: Partial<WithdrawalRecord>[]) =>
    loaded(over.map((o, i) => burn({ localId: `w-${i}`, l2TxHash: hash(`0${i}`), ...o })))

  it.each<[string, Partial<L1HistorySources>, string[]]>([
    ["saves a rebuilt burn's recipient", {}, [WALLET]],
    [
      "skips local, unreleased, recovered and hashless burns",
      {
        withdrawals: burns(
          { rebuilt: false },
          { phase: "l2_mined" },
          { phase: "recovered" },
          { l2TxHash: undefined },
        ),
      },
      [],
    ],
    [
      "skips bridge-outs, Savings moves, intents and verified donations",
      {
        withdrawals: burns(
          { recipient: ACROSS, bridgeOut: { chainId: 8453 } as WithdrawalRecord["bridgeOut"] },
          { skyMove: {} as WithdrawalRecord["skyMove"] },
          { vaultMove: {} as WithdrawalRecord["vaultMove"] },
          { recipient: EXECUTOR },
          { recipient: OTHER },
          { recipient: SIPA, intent: "registration" },
          { recipient: getAddress(Object.keys(VERIFIED_DONATION_RECIPIENTS)[0]) },
        ),
        moves: set([
          { id: "m-1", phase: "done", withdrawalLocalId: "w-3" } as MoveRecord,
          {
            id: "m-2",
            phase: "dropped",
            replayedFrom: hash("04").toUpperCase() as Hash,
          } as MoveRecord,
        ]),
      },
      [],
    ],
    [
      "skips own deposit addresses and direct deposit executors",
      {
        withdrawals: burns({ recipient: SIPA }, { recipient: EXECUTOR }),
        deposits: set([
          { sipaAddress: SIPA } as SipaDeposit,
          {
            sipaAddress: OTHER,
            direct: { recipientCommitment: TX_B, executor: EXECUTOR },
          } as SipaDeposit,
        ]),
      },
      [],
    ],
    ["waits while deposits or moves failed to load", { deposits: set([], true) }, []],
  ])("%s", (_, over, expected) => {
    expect(selectL1HistoryContacts(sources(over)).map((c) => c.input.address)).toEqual(expected)
  })

  it("omits lastUsedAt when the burn time is estimated", () => {
    const [found] = selectL1HistoryContacts(
      sources({ withdrawals: burns({ startTimeEstimated: true }) }),
    )
    expect(found.input.lastUsedAt).toBeUndefined()
  })
})

describe("l1HistoryContacts", () => {
  let db = openDatabase(memoryBackend())
  let contacts: Contacts

  beforeEach(() => {
    db = openDatabase(memoryBackend())
    contacts = createContacts({ db, now: () => Date.now() })
  })

  const mount = (
    ready = memoryStore(true),
    withdrawals = memoryStore(sources().withdrawals),
    book: L1HistoryContactsDeps["contacts"] = contacts,
  ) => {
    const t = l1HistoryContacts({
      db,
      contacts: book,
      withdrawals: withdrawals.readonly,
      deposits: memoryStore(set<SipaDeposit>([])).readonly,
      moves: memoryStore(set<MoveRecord>([])).readonly,
      ready: ready.readonly,
    })
    const rt = startRuntime([t], {
      db,
      milestones: { after: async () => true, reached: () => true },
      pace: createPace(),
      visible: memoryStore(true).readonly,
      now: () => Date.now(),
      sinceLoad: () => 0,
    })
    return { run: () => rt.wake(t), stop: () => rt.stop(), withdrawals }
  }

  it("waits for ready, saves once, keeps labels and removed wallets, and re-saves on a new burn", async () => {
    await upsertSavedL1WalletContact(contacts, { address: OTHER, name: "Cold wallet" })
    const ready = memoryStore(false)
    const withdrawals = memoryStore(
      loaded([burn(), burn({ localId: "w-2", l2TxHash: TX_B, recipient: OTHER })]),
    )
    const first = mount(ready, withdrawals)
    await first.run()
    expect((await contacts.all()).map((c) => c.address)).toEqual([OTHER])

    ready.set(true)
    await first.run()
    const saved = (await contacts.all()).find((c) => c.address === WALLET)
    expect(saved).toMatchObject({
      name: UNLABELED_L1_NAME,
      l1Wallet: { provider: "manual", provenance: "saved-recipient", lastUsedAt: 300 },
    })

    await contacts.removeEntry({ address: WALLET, addressKind: "ethereum-l1", provider: "manual" })
    first.stop()

    const again = mount()
    await again.run()
    expect((await contacts.all()).map((c) => c.address)).toEqual([OTHER])

    again.withdrawals.set(
      loaded([burn(), burn({ localId: "w-3", l2TxHash: hash("cc"), startTime: 400 })]),
    )
    await again.run()
    expect(await contacts.all()).toHaveLength(2)
    again.stop()
  })

  it("commits markers with contacts so a failed upsert rolls back and retries", async () => {
    const failing = mount(undefined, undefined, {
      ready: contacts.ready,
      upsertL1WalletContacts: async (inputs, w) => {
        await contacts.upsertL1WalletContacts(inputs, w)
        throw new Error("upsert failed")
      },
    })
    await failing.run()
    failing.stop()
    expect(await contacts.all()).toEqual([])

    const retry = mount()
    await retry.run()
    expect(await contacts.all()).toHaveLength(1)
    retry.stop()
  })
})
