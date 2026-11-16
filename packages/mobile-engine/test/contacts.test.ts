import {
  createContacts,
  memoryBackend,
  memoryStore,
  openDatabase,
  persistentStore,
  type ContactRow,
  type RecordSet,
  type RegistryTagResolution,
  type Transaction,
} from "@obsidion/front-core"
import { describe, expect, it } from "vitest"
import { adoptVerifiedNames, openContacts } from "../src/app/contacts"

const ADA = `0x${"ad".repeat(32)}`
const BOB = `0x${"b0".repeat(32)}`
const CLEO = `0x${"c1".repeat(32)}`
const MOVED = `0x${"99".repeat(32)}`
const TOKEN = {
  address: "0xd",
  name: "DAI",
  symbol: "DAI",
  decimals: 18,
  logo: "",
  amount: 5,
  price: 1,
}

const resolved = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: `0x${"5e".repeat(20)}`,
  l2Address,
  rollupId: "7",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: `0x${"6f".repeat(20)}`,
})

const sent = (to: string, timestamp: number) =>
  ({ id: to, action: "send", status: "success", to, timestamp, token: TOKEN } as Transaction)
const received = (senderL2Address: string, timestamp: number) =>
  ({
    id: senderL2Address,
    action: "receive",
    status: "success",
    from: "x",
    senderL2Address,
    timestamp,
    token: TOKEN,
  } as Transaction)

function book({ registry = { bob: BOB, cleo: CLEO } as Record<string, string> } = {}) {
  const contacts = createContacts({ db: openDatabase(memoryBackend()), now: () => 1 })
  const transactions = memoryStore<RecordSet<Transaction>>({
    records: [],
    loaded: false,
    failed: false,
  })
  const opened = openContacts({
    book: contacts,
    transactions: transactions.readonly,
    resolveFresh: async (tag) =>
      registry[tag] ? resolved(registry[tag]) : ({ status: "notFound" } as const),
  })
  return { contacts, transactions, opened }
}

const names = async (contacts: ReturnType<typeof book>["contacts"]) =>
  (await contacts.all()).map(({ tag, name, autoAdded }) => ({ tag, name, autoAdded }))

describe("the contact list", () => {
  it("lists the people a tag names, the latest paid or paying first, once the transfers are read", async () => {
    const { contacts, transactions, opened } = book()
    await contacts.addEntry({ name: "Ada", tag: "ada", address: ADA })
    await contacts.addEntry({ name: "bob", tag: "bob", address: BOB, autoAdded: true })
    await contacts.addEntry({ name: "cleo", tag: "cleo", address: CLEO })
    await contacts.upsertL1WalletContact({
      address: `0x${"11".repeat(20)}`,
      provider: "metamask",
      provenance: "saved-recipient",
      name: "MetaMask",
    })
    expect(opened.list.get().complete).toBe(false)
    transactions.set({
      records: [sent(ADA, 1_000), received(CLEO, 3_000), sent("bob", 2_000)],
      loaded: true,
      failed: false,
    })
    expect(opened.list.get()).toEqual({
      all: [
        { tag: "ada", name: "Ada", address: ADA },
        { tag: "bob", name: "bob", address: BOB, autoAdded: true },
        { tag: "cleo", name: "cleo", address: CLEO },
      ],
      recent: ["cleo", "bob", "ada"],
      complete: true,
    })
  })
})

describe("adding a contact", () => {
  it.each([
    {
      name: "someone new",
      seed: [],
      found: BOB,
      result: "added",
      saved: [{ tag: "bob", name: "bob" }],
    },
    {
      name: "someone the wallet filed from a transfer",
      seed: [{ name: "bob", tag: "bob", address: BOB, autoAdded: true }],
      found: BOB,
      result: "added",
      saved: [{ tag: "bob", name: "bob" }],
    },
    {
      name: "a contact already saved",
      seed: [{ name: "Bobby", tag: "bob", address: BOB }],
      found: BOB,
      result: "added",
      saved: [{ tag: "bob", name: "Bobby" }],
    },
    {
      name: "someone the registry has moved on from",
      seed: [],
      found: MOVED,
      result: "changed",
      saved: [],
    },
  ])(
    "saves $name only at the address the registry still names",
    async ({ seed, found, result, saved }) => {
      const { contacts, opened } = book()
      for (const entry of seed) await contacts.addEntry(entry)
      expect(await opened.addContact({ tag: "bob", address: found })).toBe(result)
      expect(await names(contacts)).toEqual(saved.map((row) => ({ ...row, autoAdded: undefined })))
    },
  )

  it("saves nobody for a tag the registry no longer knows", async () => {
    const { contacts, opened } = book({ registry: {} })
    expect(await opened.addContact({ tag: "bob", address: BOB })).toBe("changed")
    expect(await contacts.all()).toEqual([])
  })
})

describe("changing a contact", () => {
  it("renames a contact, and names them by their tag again when the name is blank", async () => {
    const { contacts, opened } = book()
    await contacts.addEntry({ name: "bob", tag: "bob", address: BOB })
    await opened.renameContact({ tag: "bob", name: "  Bobby " })
    expect(await names(contacts)).toEqual([{ tag: "bob", name: "Bobby", autoAdded: undefined }])
    await opened.renameContact({ tag: "bob", name: " " })
    expect(await names(contacts)).toEqual([{ tag: "bob", name: "bob", autoAdded: undefined }])
  })

  it("refuses a name another contact has", async () => {
    const { contacts, opened } = book()
    await contacts.addEntry({ name: "Ada", tag: "ada", address: ADA })
    await contacts.addEntry({ name: "bob", tag: "bob", address: BOB })
    await expect(opened.renameContact({ tag: "bob", name: "ada" })).rejects.toMatchObject({
      code: "contact.nameTaken",
    })
  })

  it("removes a contact, and refuses one the book does not hold", async () => {
    const { contacts, opened } = book()
    await contacts.addEntry({ name: "bob", tag: "bob", address: BOB })
    await opened.removeContact({ tag: "bob" })
    expect(await contacts.all()).toEqual([])
    await expect(opened.removeContact({ tag: "bob" })).rejects.toMatchObject({
      code: "contact.unavailable",
    })
  })
})

describe("the names the history build saved", () => {
  it("files each person once, keeps a saved contact as the user left them, and drops the store", async () => {
    const db = openDatabase(memoryBackend())
    const contacts = createContacts({ db, now: () => 1 })
    const saved = persistentStore<ContactRow>(db, {
      prefix: "acct/names",
      version: 1,
      id: (row) => row.address,
      load: "all",
    })
    for (const [tag, address] of [
      ["bob", BOB],
      ["cleo", CLEO],
    ] as const)
      await saved.put({
        id: tag,
        name: tag,
        tag,
        address,
        addressKind: "aztec-l2",
        autoAdded: true,
      })
    await contacts.addEntry({ name: "Cleo", tag: "cleo", address: CLEO })

    await adoptVerifiedNames(db, contacts)
    await adoptVerifiedNames(db, contacts)

    const byTag = (await names(contacts)).sort((a, b) => a.tag!.localeCompare(b.tag!))
    expect(byTag).toEqual([
      { tag: "bob", name: "bob", autoAdded: true },
      { tag: "cleo", name: "Cleo", autoAdded: undefined },
    ])
    expect(await db.range("acct/names/")).toEqual([])
  })

  it("writes nothing for an account that never had them", async () => {
    const db = openDatabase(memoryBackend())
    const contacts = createContacts({ db, now: () => 1 })
    await adoptVerifiedNames(db, contacts)
    expect(await db.range("acct/")).toEqual([])
    expect(await contacts.all()).toEqual([])
  })
})
