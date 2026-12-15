import { getAddress, type Hash } from "viem"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  UNLABELED_L1_NAME,
  createContacts,
  type Contacts,
} from "../../../src/engine/contacts/contacts"
import { openDatabase, type Database } from "../../../src/engine/store/database"
import {
  ensContactNames,
  l1HistoryContacts,
  selectL1HistoryContacts,
  updateSavedL1WalletContact,
  upsertDepositL1WalletContact,
  upsertSavedL1WalletContact,
  type L1HistorySources,
} from "../../../src/engine/contacts/l1WalletContacts"
import type { WithdrawalRecord } from "../../../src/core/services/bridge/types"
import type { BridgeInRecord } from "../../../src/core/services/crossChain/types"
import type { SipaDeposit } from "../../../src/engine/deposits/sipaDeposits"
import type { MoveRecord } from "../../../src/engine/moves/moveTransition"
import type { RecordSet } from "../../../src/engine/store/persistentStore"
import type { Loaded } from "../../../src/engine/store/recordSource"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { ensNames, type EnsClient, type EnsNames } from "../../../src/core/services/ens"
import { queries } from "../../../src/engine/runtime/query"
import { createPace } from "@obsidion/core/cadence"
import { memoryStore } from "../../../src/engine/store/store"
import { startRuntime } from "../../../src/engine/runtime/runtime"
import { sessions } from "../taskTable"

const testQueries = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

const ADDR = "0xabcdef0123456789abcdef0123456789abcdef01"
const COLD = "Cold wallet"
const SAVINGS = "Savings"
const ETHERFI = "ether.fi Cash"
const ZERO = "0x0000000000000000000000000000000000000000"

let contacts: Contacts
let db: Database
const backend = () => memoryBackend()
let held = backend()

beforeEach(() => {
  held = backend()
  db = openDatabase(held)
  contacts = createContacts({ db, now: () => Date.now() })
})

describe("upsertDepositL1WalletContact", () => {
  it("writes a deposit-attested row with session wallet metadata", async () => {
    await upsertDepositL1WalletContact(contacts, {
      address: ADDR,
      walletName: "MetaMask",
      walletImageUrl: "https://example/mm.png",
      walletProvider: "metamask",
      walletId: "mm-id",
      lastUsedAt: 1234,
    })

    const [entry] = await contacts.all()
    expect(entry).toMatchObject({
      name: "MetaMask",
      address: ADDR,
      addressKind: "ethereum-l1",
      avatar: { type: "image", url: "https://example/mm.png" },
      l1Wallet: {
        provider: "metamask",
        walletId: "mm-id",
        walletName: "MetaMask",
        imageUrl: "https://example/mm.png",
        provenance: "deposit-attested",
        lastUsedAt: 1234,
      },
    })
  })

  it("defaults an unlabeled funder to External Wallet / unknown", async () => {
    await upsertDepositL1WalletContact(contacts, { address: ADDR })

    const [entry] = await contacts.all()
    expect(entry).toMatchObject({
      name: UNLABELED_L1_NAME,
      l1Wallet: { provider: "unknown", provenance: "deposit-attested" },
    })
    expect(entry.avatar).toBeUndefined()
  })

  it("ignores unknown or placeholder addresses", async () => {
    await upsertDepositL1WalletContact(contacts, { address: "unknown" })
    expect(await contacts.all()).toEqual([])
  })

  it("does not persist a contact for a mint (zero-address funder)", async () => {
    await upsertDepositL1WalletContact(contacts, { address: ZERO })
    expect(await contacts.all()).toEqual([])
  })

  it("swallows storage errors", async () => {
    await contacts.ready
    held.failing.commits = true
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await expect(upsertDepositL1WalletContact(contacts, { address: ADDR })).resolves.toBeUndefined()
    warn.mockRestore()
  })
})

describe("upsertSavedL1WalletContact", () => {
  it("writes a saved-recipient row with a user label", async () => {
    await upsertSavedL1WalletContact(contacts, {
      address: ADDR,
      name: COLD,
      lastUsedAt: 9,
    })

    const [entry] = await contacts.all()
    expect(entry).toMatchObject({
      name: COLD,
      address: ADDR,
      l1Wallet: {
        provider: "manual",
        walletName: COLD,
        provenance: "saved-recipient",
        userLabeled: true,
        lastUsedAt: 9,
      },
    })
  })

  it("defaults a nameless recipient to External Wallet without userLabeled", async () => {
    await upsertSavedL1WalletContact(contacts, { address: ADDR, lastUsedAt: 1 })

    const [entry] = await contacts.all()
    expect(entry).toMatchObject({
      name: UNLABELED_L1_NAME,
      l1Wallet: { provider: "manual", provenance: "saved-recipient" },
    })
    expect(entry.l1Wallet?.userLabeled).toBeUndefined()
  })

  it("keeps a real provider, and a later manual save of the address merges into it", async () => {
    await upsertSavedL1WalletContact(contacts, {
      address: ADDR,
      name: ETHERFI,
      provider: "etherfi",
    })
    await upsertSavedL1WalletContact(contacts, { address: ADDR, name: ETHERFI })

    const entries = await contacts.all()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      name: ETHERFI,
      l1Wallet: { provider: "etherfi", provenance: "saved-recipient", userLabeled: true },
    })
  })

  it("skips the zero address", async () => {
    await upsertSavedL1WalletContact(contacts, { address: ZERO, name: "Faucet" })
    expect(await contacts.all()).toEqual([])
  })
})

describe("updateSavedL1WalletContact", () => {
  it("rewrites the label in place without changing the address", async () => {
    await upsertSavedL1WalletContact(contacts, { address: ADDR, name: "Old label" })

    const updated = await updateSavedL1WalletContact(contacts, {
      originalAddress: ADDR,
      provider: "manual",
      address: ADDR,
      name: COLD,
    })

    expect(updated).toMatchObject({ name: COLD, address: ADDR })
    const entries = await contacts.all()
    expect(entries).toHaveLength(1)
    expect(entries[0].name).toBe(COLD)
  })

  it("clears an empty name back to External Wallet", async () => {
    await upsertSavedL1WalletContact(contacts, { address: ADDR, name: COLD })

    const updated = await updateSavedL1WalletContact(contacts, {
      originalAddress: ADDR,
      provider: "manual",
      address: ADDR,
      name: "  ",
    })

    expect(updated.name).toBe(UNLABELED_L1_NAME)
    expect(updated.l1Wallet?.userLabeled).toBeUndefined()
  })

  it("throws for a mint (zero-address) instead of writing", async () => {
    await expect(
      updateSavedL1WalletContact(contacts, {
        originalAddress: ZERO,
        provider: "manual",
        address: ZERO,
        name: "Faucet",
      }),
    ).rejects.toMatchObject({ code: "unknown" })
    expect(await contacts.all()).toEqual([])
  })
})

/** The task in a runtime of its own; returns its stop. */
function naming(names: EnsNames): () => void {
  const runtime = sessions(startRuntime)
  runtime.tasks.push(ensContactNames(contacts, names))
  runtime.start()
  return runtime.end
}

describe("ensContactNames", () => {
  const getClient = () => ({ getEnsName: async () => "niallinio.eth" } as unknown as EnsClient)

  it("names an unlabeled L1 contact after its ENS name, but keeps a user's label", async () => {
    const LABELED = "0x1111111111111111111111111111111111111111"
    await upsertSavedL1WalletContact(contacts, { address: ADDR })
    await upsertSavedL1WalletContact(contacts, { address: LABELED, name: SAVINGS })
    const stop = naming(ensNames(testQueries(), getClient))

    await vi.waitFor(async () => {
      const names = (await contacts.all()).map((e) => [e.address, e.name])
      expect(names).toEqual([
        [ADDR, "niallinio.eth"],
        [LABELED, SAVINGS],
      ])
    })
    stop()
  })
})

describe("ensContactNames, racing the user", () => {
  it("leaves a contact the user renamed while its ENS name was being looked up", async () => {
    const ADDR = "0x2222222222222222222222222222222222222222"
    await upsertSavedL1WalletContact(contacts, { address: ADDR })
    const renaming = async () => {
      await updateSavedL1WalletContact(contacts, {
        originalAddress: ADDR,
        provider: "manual",
        address: ADDR,
        name: SAVINGS,
      })
      return "late.eth"
    }
    const stop = naming(
      ensNames(testQueries(), () => ({ getEnsName: renaming } as unknown as EnsClient)),
    )

    await vi.waitFor(async () => expect((await contacts.all())[0].name).toBe(SAVINGS))
    await new Promise((r) => setTimeout(r, 20))
    expect((await contacts.all())[0].name).toBe(SAVINGS)
    stop()
  })
})

const addr = (hex: string) => getAddress(`0x${hex.repeat(20)}`)
const hash = (hex: string) => `0x${hex.repeat(32)}` as Hash
const [FUNDER, BRIDGER, RECIPIENT, SOLVER, SIPA, SIPA_B] = ["11", "22", "33", "44", "55", "66"].map(
  addr,
)
const [TX_A, TX_B] = ["aa", "bb"].map(hash)

const deposit = (over: Partial<SipaDeposit> = {}) =>
  ({
    sipaAddress: SIPA,
    fundingFromAddress: FUNDER,
    funding: "plain",
    startTime: 100,
    phase: "claimed",
    ...over,
  } as SipaDeposit)

const bridgeIn = (over: Partial<BridgeInRecord> = {}) =>
  ({
    id: "bi-1",
    depositor: BRIDGER,
    recipient: SIPA_B,
    status: "filled",
    startTime: 200,
    ...over,
  } as BridgeInRecord)

const withdrawal = (over: Partial<WithdrawalRecord> = {}) =>
  ({
    localId: "w-1",
    l2TxHash: TX_A,
    recipient: RECIPIENT,
    recipientProvenance: "saved-recipient",
    phase: "done",
    startTime: 300,
    rebuilt: true,
    ...over,
  } as WithdrawalRecord)

const move = (over: Partial<MoveRecord> = {}) =>
  ({ id: "m-1", phase: "done", withdrawalLocalId: "w-1", ...over } as MoveRecord)

const recordSet = <T>(records: T[], loaded = true, failed = false): RecordSet<T> => ({
  records,
  loaded,
  failed,
})
const loaded = <T>(records: T[], hydrated = true): Loaded<T> => ({ records, hydrated })

const historySources = (over: Partial<L1HistorySources> = {}): L1HistorySources => ({
  deposits: recordSet([]),
  bridgeIns: loaded([]),
  withdrawals: loaded([]),
  moves: recordSet([]),
  withdrawalsRescanned: true,
  replayed: true,
  readsFills: true,
  ...over,
})

describe("selectL1HistoryContacts", () => {
  const REPLAYED_MOVE_TX = hash("05")
  const DROPPED_MOVE_TX = hash("06")
  it.each<[string, Partial<L1HistorySources>, [string, string, string][]]>([
    [
      "includes plain deposit, filled/pending bridge-ins, and rebuilt withdrawal",
      {
        deposits: recordSet([deposit()]),
        bridgeIns: loaded([bridgeIn(), bridgeIn({ id: "bi-2", status: "pending" })]),
        withdrawals: loaded([withdrawal()]),
      },
      [
        [`deposit:${SIPA.toLowerCase()}`, FUNDER, "deposit-attested"],
        ["bridgeIn:bi-1", BRIDGER, "deposit-attested"],
        ["bridgeIn:bi-2", BRIDGER, "deposit-attested"],
        [`withdrawal:${TX_A}`, RECIPIENT, "saved-recipient"],
      ],
    ],
    [
      "waits on unread deposits when readsFills is on, and skips bridge solvers",
      {
        deposits: recordSet([
          deposit({ funding: undefined, fundingFromAddress: SOLVER }),
          deposit({ sipaAddress: SIPA_B, funding: "bridge", fundingFromAddress: SOLVER }),
        ]),
        readsFills: true,
      },
      [],
    ],
    [
      "includes unread deposit immediately when readsFills is off",
      {
        deposits: recordSet([deposit({ funding: undefined })]),
        readsFills: false,
      },
      [[`deposit:${SIPA.toLowerCase()}`, FUNDER, "deposit-attested"]],
    ],
    [
      "skips direct, registration, backup, burn-funded, and bridge-paid deposits",
      {
        deposits: recordSet([
          deposit({ direct: { recipientCommitment: TX_A } }),
          deposit({ sipaAddress: SIPA_B, intent: "add-passkey" }),
          deposit({ sipaAddress: FUNDER, intent: "registration" }),
          deposit({ sipaAddress: RECIPIENT, funding: "plain" }),
          deposit({ sipaAddress: SOLVER, funding: "plain", fundingFromAddress: SOLVER }),
        ]),
        bridgeIns: loaded([bridgeIn({ recipient: SOLVER })]),
        // Rebuilt burn with no `intent` still excludes its target SIPA from deposits.
        withdrawals: loaded([withdrawal({ recipient: RECIPIENT, rebuilt: true })]),
      },
      [["bridgeIn:bi-1", BRIDGER, "deposit-attested"]],
    ],
    [
      "skips pays and non-active bridge-ins",
      {
        bridgeIns: loaded([
          bridgeIn({ id: "bi-pay", pays: { tag: "alice" } }),
          bridgeIn({ id: "bi-fail", status: "failed" }),
          bridgeIn({ id: "bi-sign", status: "signing" }),
        ]),
      },
      [],
    ],
    [
      "skips local, failed, move (local or replayedFrom), and own-SIPA burns; keeps dropped-move burns",
      {
        deposits: recordSet([deposit({ sipaAddress: SIPA_B, fundingFromAddress: undefined })]),
        withdrawals: loaded([
          withdrawal({ localId: "w-local", l2TxHash: TX_A, rebuilt: false }),
          withdrawal({ localId: "w-fail", l2TxHash: TX_B, phase: "failed" }),
          withdrawal({ localId: "w-sky", l2TxHash: hash("01"), skyMove: {} as never }),
          withdrawal({ localId: "w-vault", l2TxHash: hash("02"), vaultMove: {} as never }),
          withdrawal({ localId: "w-move", l2TxHash: hash("03") }),
          withdrawal({ localId: "w-sipa", l2TxHash: hash("04"), recipient: SIPA_B }),
          withdrawal({ localId: "w-replayed-move", l2TxHash: REPLAYED_MOVE_TX }),
          withdrawal({ localId: "w-dropped-move", l2TxHash: DROPPED_MOVE_TX }),
        ]),
        moves: recordSet([
          move({ withdrawalLocalId: "w-move" }),
          move({
            id: "m-2",
            withdrawalLocalId: undefined,
            replayedFrom: REPLAYED_MOVE_TX.toUpperCase() as Hash,
          }),
          move({ id: "m-3", phase: "dropped", withdrawalLocalId: "w-dropped-move" }),
        ]),
      },
      [[`withdrawal:${DROPPED_MOVE_TX}`, RECIPIENT, "saved-recipient"]],
    ],
    [
      "holds deposits until withdrawalsRescanned and withdrawals until replayed or stores ready",
      {
        deposits: recordSet([deposit()]),
        withdrawals: loaded([withdrawal()]),
        withdrawalsRescanned: false,
        replayed: false,
      },
      [],
    ],
    [
      "skips deposits when deposits store failed and withdrawals when moves store failed",
      {
        deposits: recordSet([deposit()], true, true),
        withdrawals: loaded([withdrawal()]),
        moves: recordSet([], true, true),
      },
      [],
    ],
  ])("%s", (_, over, expected) => {
    const got = selectL1HistoryContacts(historySources(over)).map((c) => [
      c.key,
      c.input.address,
      c.input.provenance,
    ])
    expect(got).toEqual(expected)
  })
})

describe("l1HistoryContacts", () => {
  const startHistoryTask = (
    over: Partial<L1HistorySources> = {},
    withdrawals = memoryStore(historySources(over).withdrawals),
  ) => {
    const s = historySources(over)
    const runtime = sessions(startRuntime)
    runtime.tasks.push(
      l1HistoryContacts({
        db,
        contacts,
        deposits: memoryStore(s.deposits).readonly,
        bridgeIns: memoryStore(s.bridgeIns).readonly,
        withdrawals: withdrawals.readonly,
        moves: memoryStore(s.moves).readonly,
        withdrawalsRescanned: memoryStore(s.withdrawalsRescanned).readonly,
        replayed: memoryStore(s.replayed).readonly,
        readsFills: true,
      }),
    )
    runtime.start()
    return { stop: runtime.end, withdrawals }
  }

  it("syncs deposits, bridge-ins, and rebuilt withdrawals once, keeps local aliases and wallet names, and does not resurrect removed wallets", async () => {
    await upsertDepositL1WalletContact(contacts, {
      address: FUNDER,
      walletName: "Rabby",
      walletProvider: "rabby",
      lastUsedAt: 50,
    })
    await upsertSavedL1WalletContact(contacts, { address: BRIDGER, name: COLD, lastUsedAt: 50 })

    const initial: Partial<L1HistorySources> = {
      deposits: recordSet([deposit()]),
      bridgeIns: loaded([bridgeIn()]),
      withdrawals: loaded([withdrawal()]),
    }

    const first = startHistoryTask(initial)
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(3))

    const rows = await contacts.all()
    expect(rows.find((c) => c.address === FUNDER)).toMatchObject({
      name: "Rabby",
      l1Wallet: {
        provider: "rabby",
        walletName: "Rabby",
        provenance: "deposit-attested",
        lastUsedAt: 100,
      },
    })
    expect(rows.find((c) => c.address === BRIDGER)).toMatchObject({
      name: COLD,
      l1Wallet: {
        provider: "unknown",
        provenance: "deposit-attested",
        userLabeled: true,
        lastUsedAt: 200,
      },
    })
    expect(rows.find((c) => c.address === RECIPIENT)).toMatchObject({
      name: UNLABELED_L1_NAME,
      l1Wallet: { provider: "manual", provenance: "saved-recipient", lastUsedAt: 300 },
    })

    // Deleting a synced wallet must not be undone by existing history, even across a restart.
    await contacts.removeEntry({
      address: RECIPIENT,
      addressKind: "ethereum-l1",
      provider: "manual",
    })
    first.stop()

    const again = startHistoryTask(initial)
    await new Promise((r) => setTimeout(r, 20))
    expect((await contacts.all()).map((c) => c.address)).toEqual([FUNDER, BRIDGER])

    // A brand-new withdrawal to the same address adds it back.
    again.withdrawals.set(
      loaded([withdrawal(), withdrawal({ localId: "w-2", l2TxHash: TX_B, startTime: 400 })]),
    )
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(3))
    expect((await contacts.all()).find((c) => c.address === RECIPIENT)?.l1Wallet?.lastUsedAt).toBe(
      400,
    )
    again.stop()
  })

  it("commits contacts and seen markers atomically so a failed write does not skip a retry", async () => {
    await contacts.ready
    held.failing.commits = true
    const initial: Partial<L1HistorySources> = { deposits: recordSet([deposit()]) }

    const first = startHistoryTask(initial)
    await new Promise((r) => setTimeout(r, 30))
    expect(await contacts.all()).toEqual([])
    expect([...held.entries.keys()].filter((k) => k.startsWith("acct/l1HistoryContacts/"))).toEqual(
      [],
    )
    first.stop()

    held.failing.commits = false
    const retry = startHistoryTask(initial)
    await vi.waitFor(async () => expect(await contacts.all()).toHaveLength(1))
    expect([...held.entries.keys()]).toContain(
      `acct/l1HistoryContacts/deposit:${SIPA.toLowerCase()}`,
    )
    retry.stop()
  })
})
