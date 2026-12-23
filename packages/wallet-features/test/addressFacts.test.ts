/**
 * The fresh-address verdict: what the L1 reads and this wallet's own records say about a
 * destination, and which of them wins when several apply.
 */
import { describe, expect, it, vi } from "vitest"
import { getAddress, type Address } from "viem"
import { createPace } from "@obsidion/core/cadence"
import {
  l1AddressActivities,
  memoryStore,
  queries,
  type BridgeInRecord,
  type Contact,
  type L1AddressActivity,
  type Lookup,
  type QueryState,
  type SipaDeposit,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import {
  addressFacts,
  selectAddressFactsRead,
  selectDepositFunders,
  verdictFromFacts,
  type AddressFacts,
  type FreshAddressVerdict,
} from "../src/addressFacts"
import type { ChainActivity } from "../src/flows/pageChain"

const testQuery = () =>
  queries({ pace: createPace(), visible: memoryStore(true).readonly, now: () => Date.now() })

const TARGET = getAddress(`0x${"dd".repeat(20)}`)
const LOWER = TARGET.toLowerCase() as Address
const OTHER = getAddress(`0x${"ee".repeat(20)}`)
const LOCKED = new Error("store locked")

const cl = (nonce = 0, balance = 0n, code = "0x") => ({
  getTransactionCount: vi.fn().mockResolvedValue(nonce),
  getBalance: vi.fn().mockResolvedValue(balance),
  getCode: vi.fn().mockResolvedValue(code),
})
const down = () => vi.fn().mockRejectedValue(new Error("rpc down"))
const allDown = () => ({ getTransactionCount: down(), getBalance: down(), getCode: down() })

const rec = (extra: Partial<WithdrawalRecord> = {}) =>
  ({ recipient: TARGET, phase: "done", ...extra } as WithdrawalRecord)

type ContactExtra = Partial<Pick<Contact, "address" | "addressKind">> & {
  deletedAt?: number
  lastUsedAt?: number
}
const contact =
  (provenance: "deposit-attested" | "saved-recipient") =>
  ({ address = TARGET, addressKind = "ethereum-l1", ...l1 }: ContactExtra = {}): Contact => ({
    name: "wallet",
    address,
    addressKind,
    l1Wallet: { provider: "manual", provenance, ...l1 },
  })
const att = contact("deposit-attested")
const sav = contact("saved-recipient")

const dep = (extra: Partial<SipaDeposit> = {}) =>
  ({ fundingFromAddress: TARGET, ...extra } as SipaDeposit)

const bri = (status: BridgeInRecord["status"] = "filled", extra: Partial<BridgeInRecord> = {}) =>
  ({ depositor: TARGET, status, ...extra } as BridgeInRecord)

type Client = ReturnType<typeof cl>
/** An Error in place of a list is a store that did not load. */
const rows = <T>(list: T[] | Error) =>
  list instanceof Error ? { records: [], read: false } : { records: list, read: true }
const deps = (
  client: Client = cl(),
  w: WithdrawalRecord[] | Error = [],
  c: Contact[] | Error = [],
  s: SipaDeposit[] | Error = [],
  b: BridgeInRecord[] = [],
) => ({ client, w, c, s, b })
const readFacts = async (address: Address, { client, w, c, s, b }: ReturnType<typeof deps>) => {
  const activity = await l1AddressActivities(testQuery(), () => client)(address).read()
  const funders = selectDepositFunders(
    s instanceof Error
      ? { records: [], loaded: true, failed: true }
      : { records: s, loaded: true, failed: false },
    { records: b, hydrated: true },
  )
  return addressFacts(address, activity, [], undefined, rows(w), rows(c), funders)
}

const FRESH: AddressFacts = {
  code: false,
  nonce: 0,
  balance: 0n,
  elsewhere: [],
  local: null,
  withdrawals: 0,
  localRead: true,
}

describe("verdictFromFacts", () => {
  it.each<[string, FreshAddressVerdict, Partial<AddressFacts>]>([
    ["every read clean", "fresh", {}],
    ["code", "contract", { code: true }],
    [
      "code over a deposit link and history",
      "contract",
      {
        code: true,
        nonce: 3,
        balance: 5n,
        local: { kind: "linked-deposit" },
      },
    ],
    [
      "deposit link over history",
      "linked-deposit",
      { nonce: 3, local: { kind: "linked-deposit" } },
    ],
    [
      "prior withdrawal over history",
      "withdrew-before",
      {
        balance: 5n,
        local: { kind: "withdrew-before" },
      },
    ],
    ["nonce", "history", { nonce: 1 }],
    ["balance", "history", { balance: 1n }],
    ["history with the code read down", "history", { code: undefined, nonce: 2 }],
    ["activity on another chain", "history", { elsewhere: [8453] }],
    [
      "activity on another chain with an L1 read down",
      "history",
      { balance: undefined, elsewhere: [8453] },
    ],
    [
      "a local record with every chain read down",
      "linked-deposit",
      {
        code: undefined,
        nonce: undefined,
        balance: undefined,
        local: { kind: "linked-deposit" },
      },
    ],
    ["code read down", "unknown", { code: undefined }],
    ["nonce read down", "unknown", { nonce: undefined }],
    ["balance read down", "unknown", { balance: undefined }],
    ["a local store down", "unknown", { localRead: false }],
  ])("%s -> %s", (_, verdict, facts) => {
    expect(verdictFromFacts({ ...FRESH, ...facts })).toBe(verdict)
  })
})

describe("addressFacts", () => {
  it.each<[string, FreshAddressVerdict, ReturnType<typeof deps>]>([
    ["balance", "history", deps(cl(0, 1n))],
    ["saved-recipient contact", "withdrew-before", deps(cl(), [], [sav()])],
    // precedence
    ["everything at once", "contract", deps(cl(3, 5n, "0x6000"), [rec()], [att(), sav()])],
    ["everything but code", "linked-deposit", deps(cl(3, 5n), [rec()], [att(), sav()])],
    ["saved contact, record and nonce", "withdrew-before", deps(cl(3, 5n), [rec()], [sav()])],
    // failed reads
    ["every read down, nothing local", "unknown", deps(allDown())],
    ["one read down, nothing local", "unknown", deps({ ...cl(), getBalance: down() })],
    ["every read down, attested contact", "linked-deposit", deps(allDown(), [], [att()])],
    ["getCode down, nonce 2", "history", deps({ ...cl(2), getCode: down() })],
    ["a store throws, nothing else", "unknown", deps(cl(), [], LOCKED)],
    ["records throw, attested contact", "linked-deposit", deps(cl(), LOCKED, [att()])],
    ["deposits throw, nothing else", "unknown", deps(cl(), [], [], LOCKED)],
    // deposit records
    ["funded a deposit", "linked-deposit", deps(cl(3), [rec()], [], [dep()])],
    ["relayed a bridge fill", "fresh", deps(cl(), [], [], [dep({ funding: "bridge" })])],
    ["funded another deposit", "fresh", deps(cl(), [], [], [dep({ fundingFromAddress: OTHER })])],
    // bridge-ins
    ["sent a bridge fill", "linked-deposit", deps(cl(), [], [], [], [bri()])],
    ["sent a bridge-in still pending", "linked-deposit", deps(cl(), [], [], [], [bri("pending")])],
    ["a bridge-in that never left", "fresh", deps(cl(), [], [], [], [bri("failed")])],
    [
      "bridged to someone else's deposit",
      "fresh",
      deps(cl(), [], [], [], [bri("filled", { pays: {} as BridgeInRecord["pays"] })]),
    ],
    // local filters
    ["tombstoned contact", "fresh", deps(cl(), [], [att({ deletedAt: 10 })])],
    ["revived contact", "linked-deposit", deps(cl(), [], [att({ deletedAt: 10, lastUsedAt: 20 })])],
    ["removed after last use", "fresh", deps(cl(), [], [sav({ deletedAt: 30, lastUsedAt: 20 })])],
    ["aztec-l2 contact, same string", "fresh", deps(cl(), [], [sav({ addressKind: "aztec-l2" })])],
    ["failed record", "fresh", deps(cl(), [rec({ phase: "failed" })])],
    ["registration burn", "fresh", deps(cl(), [rec({ intent: "registration" })])],
    ["in-flight record", "withdrew-before", deps(cl(), [rec({ phase: "submitting" })])],
    [
      "another address",
      "fresh",
      deps(cl(), [rec({ recipient: OTHER })], [att({ address: OTHER })]),
    ],
    ["lowercase record", "withdrew-before", deps(cl(), [rec({ recipient: LOWER })])],
    ["lowercase contact", "linked-deposit", deps(cl(), [], [att({ address: LOWER })])],
  ])("%s -> %s", async (_, verdict, d) => {
    expect(verdictFromFacts(await readFacts(TARGET, d))).toBe(verdict)
  })

  it("counts the withdrawals sent to the address", async () => {
    const facts = await readFacts(
      TARGET,
      deps(cl(), [
        rec(),
        rec({ recipient: LOWER }),
        rec({ phase: "failed" }),
        rec({ recipient: OTHER }),
      ]),
    )
    expect(facts.withdrawals).toBe(2)
  })
})

describe("selectAddressFactsRead", () => {
  const ACTIVITY: L1AddressActivity = { code: false, nonce: 0, balance: 0n }
  const ANSWERED: Lookup<L1AddressActivity> = { status: "answered", value: ACTIVITY }
  const NAMED: QueryState<string | null> = { status: "ready", value: "dd.eth", refreshing: false }
  const UNNAMED: QueryState<string | null> = { status: "pending", refreshing: false }
  const NAME_DOWN: QueryState<string | null> = {
    status: "failed",
    error: LOCKED,
    refreshing: false,
  }
  const OTHERS: Lookup<readonly ChainActivity[]> = {
    status: "answered",
    value: [{ chainId: 8453, active: true }, { chainId: 10, active: false }, { chainId: 56 }],
  }
  const NO_OTHERS: Lookup<readonly ChainActivity[]> = { status: "answered", value: [] }
  const read = (
    lookup: Lookup<L1AddressActivity>,
    name: QueryState<string | null> = NAMED,
    address: Address | null = TARGET,
    others: Lookup<readonly ChainActivity[]> = NO_OTHERS,
  ) =>
    selectAddressFactsRead(
      address,
      lookup,
      others,
      name,
      { records: [rec()], hydrated: true },
      { records: [], loaded: true, failed: false },
      { read: true, addresses: [] },
    )

  it.each<[string, string, Lookup<L1AddressActivity>, QueryState<string | null>?]>([
    ["no lookup", "idle", { status: "idle" }],
    ["the debounce or the read", "checking", { status: "waiting", late: false }],
    ["an answer before its name", "checking", ANSWERED, UNNAMED],
    ["a read past the wait", "timeout", { status: "waiting", late: true }],
    ["a read that failed", "timeout", { status: "failed", error: LOCKED }],
    ["an answer and its name", "read", ANSWERED],
    ["an answer whose name read failed", "read", ANSWERED, NAME_DOWN],
  ])("%s -> %s", (_, kind, lookup, name) => {
    expect(read(lookup, name).kind).toBe(kind)
  })

  it.each<[string, string, Lookup<readonly ChainActivity[]>]>([
    ["other chains still reading", "checking", { status: "waiting", late: false }],
    ["other chains past the wait", "read", { status: "waiting", late: true }],
    ["other chains failed", "read", { status: "failed", error: LOCKED }],
  ])("an L1 answer with %s -> %s", (_, kind, others) => {
    expect(read(ANSWERED, NAMED, TARGET, others).kind).toBe(kind)
  })

  it.each<[string, Lookup<readonly ChainActivity[]>, number[]]>([
    ["the chains that found activity", OTHERS, [8453]],
    ["none once other chains run late", { status: "waiting", late: true }, []],
  ])("lists %s", (_, others, elsewhere) => {
    const result = read(ANSWERED, NAMED, TARGET, others)
    expect(result.kind === "read" && result.facts.elsewhere).toEqual(elsewhere)
  })

  it("is idle without an address, whatever the lookup holds", () => {
    expect(read(ANSWERED, NAMED, null)).toEqual({ kind: "idle" })
  })

  it("reads the facts with the name and this wallet's records", () => {
    expect(read(ANSWERED)).toEqual({
      kind: "read",
      facts: {
        ...ACTIVITY,
        elsewhere: [],
        ensName: "dd.eth",
        local: { kind: "withdrew-before" },
        withdrawals: 1,
        localRead: true,
      },
    })
  })

  it("leaves the name unread when its read failed", () => {
    const result = read(ANSWERED, NAME_DOWN)
    expect(result.kind === "read" && result.facts.ensName).toBeUndefined()
  })
})
