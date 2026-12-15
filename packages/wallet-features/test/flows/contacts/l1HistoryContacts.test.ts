import { getAddress, type Hash } from "viem"
import { beforeEach, describe, expect, it, vi } from "vitest"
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
import { sessions } from "../../../../front-core/test/engine/taskTable"

const addr = (hex: string) => getAddress(`0x${hex.repeat(20)}`)
const hash = (hex: string) => `0x${hex.repeat(32)}` as Hash
const [WALLET, OTHER, SIPA, EXECUTOR, ACROSS] = ["11", "22", "33", "44", "55"].map(addr)
const [TX_A, TX_B] = ["aa", "bb"].map(hash)
const LABEL = "Cold wallet"

const withdrawal = (over: Partial<WithdrawalRecord> = {}) =>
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

const move = (over: Partial<MoveRecord>) => ({ id: "m-1", phase: "done", ...over } as MoveRecord)

const recordSet = <T>(records: T[], failed = false): RecordSet<T> => ({
  records,
  loaded: true,
  failed,
})
const loaded = <T>(records: T[]): Loaded<T> => ({ records, hydrated: true })
/** Lets the runtime run what it can on real timers. */
const settle = () => new Promise((r) => setTimeout(r, 20))

const sources = (over: Partial<L1HistorySources> = {}): L1HistorySources => ({
  withdrawals: loaded([withdrawal()]),
  deposits: recordSet([]),
  moves: recordSet([]),
  ...over,
})

describe("selectL1HistoryContacts", () => {
  const burns = (...over: Partial<WithdrawalRecord>[]) =>
    loaded(over.map((o, i) => withdrawal({ localId: `w-${i}`, l2TxHash: hash(`0${i}`), ...o })))

  it.each<[string, Partial<L1HistorySources>, string[]]>([
    ["saves a rebuilt burn's recipient", {}, [WALLET]],
    [
      "skips a burn this device sent, one not yet released, a recovered one and one with no hash",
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
      "skips a bridge-out, whose recipient is on another chain",
      {
        withdrawals: burns({
          recipient: ACROSS,
          bridgeOut: { chainId: 8453 } as WithdrawalRecord["bridgeOut"],
        }),
      },
      [],
    ],
    [
      "skips Savings move and intent burns, whether the burn or any move marks them",
      {
        withdrawals: burns(
          { skyMove: {} as WithdrawalRecord["skyMove"] },
          { vaultMove: {} as WithdrawalRecord["vaultMove"] },
          { recipient: EXECUTOR },
          { recipient: OTHER },
          { recipient: SIPA, intent: "registration" },
        ),
        moves: recordSet([
          move({ withdrawalLocalId: "w-2" }),
          move({ phase: "dropped", replayedFrom: hash("03").toUpperCase() as Hash }),
        ]),
      },
      [],
    ],
    [
      "skips a burn to the wallet's own deposit address or a direct deposit's executor",
      {
        withdrawals: burns({ recipient: SIPA }, { recipient: EXECUTOR }),
        deposits: recordSet([
          { sipaAddress: SIPA } as SipaDeposit,
          {
            sipaAddress: OTHER,
            direct: { recipientCommitment: TX_B, executor: EXECUTOR },
          } as SipaDeposit,
        ]),
      },
      [],
    ],
    [
      "skips a donation to a verified recipient",
      {
        withdrawals: burns({ recipient: getAddress(Object.keys(VERIFIED_DONATION_RECIPIENTS)[0]) }),
      },
      [],
    ],
    ["waits while the deposits failed to load", { deposits: recordSet([], true) }, []],
    ["waits while the moves failed to load", { moves: recordSet([], true) }, []],
  ])("%s", (_, over, expected) => {
    expect(selectL1HistoryContacts(sources(over)).map((c) => c.input.address)).toEqual(expected)
  })

  it("leaves the last use unset when the burn's time is an estimate", () => {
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

  const start = (
    ready = memoryStore(true),
    withdrawals = memoryStore(sources().withdrawals),
    book: L1HistoryContactsDeps["contacts"] = contacts,
  ) => {
    const runtime = sessions(startRuntime)
    runtime.tasks.push(
      l1HistoryContacts({
        db,
        contacts: book,
        withdrawals: withdrawals.readonly,
        deposits: memoryStore(recordSet<SipaDeposit>([])).readonly,
        moves: memoryStore(recordSet<MoveRecord>([])).readonly,
        ready: ready.readonly,
      }),
    )
    runtime.start()
    return { stop: runtime.end, withdrawals }
  }

  it("waits for the history, saves once and does not bring back a removed wallet", async () => {
    await upsertSavedL1WalletContact(contacts, { address: OTHER, name: LABEL })
    const ready = memoryStore(false)
    const withdrawals = memoryStore(
      loaded([withdrawal(), withdrawal({ localId: "w-2", l2TxHash: TX_B, recipient: OTHER })]),
    )
    const first = start(ready, withdrawals)
    await settle()
    expect((await contacts.all()).map((c) => c.address)).toEqual([OTHER])

    ready.set(true)
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(2))
    const rows = await contacts.all()
    expect(rows.find((c) => c.address === WALLET)).toMatchObject({
      name: UNLABELED_L1_NAME,
      l1Wallet: { provider: "manual", provenance: "saved-recipient", lastUsedAt: 300 },
    })

    await contacts.removeEntry({ address: WALLET, addressKind: "ethereum-l1", provider: "manual" })
    first.stop()
    const again = start()
    await settle()
    expect((await contacts.all()).map((c) => c.address)).toEqual([OTHER])

    // A later burn to the same address saves it again.
    again.withdrawals.set(
      loaded([withdrawal(), withdrawal({ localId: "w-3", l2TxHash: hash("cc"), startTime: 400 })]),
    )
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(2))
    again.stop()
  })

  it("commits the markers with the contacts, so a failed upsert is retried", async () => {
    const first = start(undefined, undefined, {
      ready: contacts.ready,
      upsertL1WalletContacts: async (inputs, w) => {
        await contacts.upsertL1WalletContacts(inputs, w)
        throw new Error("upsert failed")
      },
    })
    await settle()
    first.stop()
    expect(await contacts.all()).toEqual([])

    const retry = start()
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(1))
    retry.stop()
  })
})
