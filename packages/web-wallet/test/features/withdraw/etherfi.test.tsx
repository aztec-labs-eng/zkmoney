/**
 * The saved ether.fi Cash address: the most recently used live row is the default, a replacement
 * rewrites that row, and a rewrite the store refuses saves afresh.
 */
import { act, createElement } from "react"
import { createRoot } from "react-dom/client"
import { afterEach, describe, expect, it, vi } from "vitest"
import { getAddress, type Address } from "viem"
import type { Contact, Contacts } from "@obsidion/front-core"
import { testContacts } from "../../support/contacts"

const { saveEtherfiAddress, useSavedEtherfiAddress } = await import(
  "../../../src/features/withdraw/etherfi"
)
const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")

const SAVED = getAddress(`0x${"aa".repeat(20)}`)
const NEXT = getAddress(`0x${"bb".repeat(20)}`)

const etherfiRow = (address: string, lastUsedAt: number, deletedAt?: number): Contact =>
  ({
    name: "ether.fi Cash",
    address,
    addressKind: "ethereum-l1",
    l1Wallet: { provider: "etherfi", provenance: "saved-recipient", lastUsedAt, deletedAt },
  } as Contact)

afterEach(closeSession)

async function savedOf(rows: Contact[]): Promise<Address | null | undefined> {
  const book = testContacts()
  await book.addEntries(rows)
  await book.all()
  openTestSession({ contacts: book })
  let seen: Address | null | undefined
  const Probe = () => {
    seen = useSavedEtherfiAddress()
    return null
  }
  const root = createRoot(document.createElement("div"))
  await act(async () => root.render(createElement(Probe)))
  await act(async () => root.unmount())
  return seen
}

describe("useSavedEtherfiAddress", () => {
  it("starts from the most recently used ether.fi row", async () => {
    expect(await savedOf([etherfiRow(SAVED, 1), etherfiRow(NEXT, 2)])).toBe(NEXT)
  })

  it("ignores a removed ether.fi address", async () => {
    expect(await savedOf([etherfiRow(SAVED, 1, 2)])).toBeNull()
  })
})

describe("saveEtherfiAddress", () => {
  const book = (update: Contacts["updateL1WalletContact"]) => ({
    updateL1WalletContact: vi.fn(update),
    upsertL1WalletContact: vi.fn(async () => etherfiRow(NEXT, 1)),
  })

  it("rewrites the saved row when a new address replaces it", async () => {
    const contacts = book(async () => etherfiRow(NEXT, 1))
    await saveEtherfiAddress(contacts, NEXT, SAVED)
    expect(contacts.updateL1WalletContact).toHaveBeenCalledWith({
      originalAddress: SAVED,
      provider: "etherfi",
      address: NEXT,
      name: "ether.fi Cash",
    })
    expect(contacts.upsertL1WalletContact).not.toHaveBeenCalled()
  })

  it("saves afresh when the store refuses the rewrite", async () => {
    const contacts = book(async () => {
      throw new Error("collision")
    })
    await saveEtherfiAddress(contacts, NEXT, SAVED)
    expect(contacts.upsertL1WalletContact).toHaveBeenCalledWith(
      expect.objectContaining({ address: NEXT, provider: "etherfi" }),
    )
  })
})
