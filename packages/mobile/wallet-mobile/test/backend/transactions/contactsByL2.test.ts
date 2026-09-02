/**
 * `createContactsByL2FromStorage` over a fake `ContactStorageLike`: case-insensitive lookup
 * scoped to tagged `aztec-l2` entries, null on miss/throw, and `registerL2` best-effort add.
 */

import { describe, expect, it, vi } from "vitest"

import {
  createContactsByL2FromStorage,
  type ContactStorageLike,
} from "../../../src/backend/transactions/contactsByL2"

type ContactEntry = Awaited<ReturnType<ContactStorageLike["getEntries"]>>[number]

function fakeStorage(entries: ContactEntry[]): ContactStorageLike {
  return {
    getEntries: vi.fn(async () => entries),
    addEntry: vi.fn(async () => undefined),
  }
}

describe("createContactsByL2FromStorage", () => {
  it("finds a contact by case-insensitive L2 address match", async () => {
    const storage = fakeStorage([{ tag: "alice", address: "0xABCdef", addressKind: "aztec-l2" }])
    const contacts = createContactsByL2FromStorage(storage)

    const result = await contacts.findByL2Address("0xabcDEF")
    expect(result).toEqual({ tag: "alice" })
  })

  it("ignores entries missing a tag", async () => {
    const storage = fakeStorage([{ address: "0xabc", addressKind: "aztec-l2" }])
    const contacts = createContactsByL2FromStorage(storage)

    expect(await contacts.findByL2Address("0xabc")).toBeNull()
  })

  it("ignores entries with a non-aztec-l2 addressKind", async () => {
    const storage = fakeStorage([{ tag: "alice", address: "0xabc", addressKind: "l1" }])
    const contacts = createContactsByL2FromStorage(storage)

    expect(await contacts.findByL2Address("0xabc")).toBeNull()
  })

  it("returns null when no entry matches", async () => {
    const storage = fakeStorage([{ tag: "alice", address: "0xabc", addressKind: "aztec-l2" }])
    const contacts = createContactsByL2FromStorage(storage)

    expect(await contacts.findByL2Address("0xdef")).toBeNull()
  })

  it("returns null when getEntries throws", async () => {
    const storage: ContactStorageLike = {
      getEntries: vi.fn(async () => {
        throw new Error("storage boom")
      }),
      addEntry: vi.fn(async () => undefined),
    }
    const contacts = createContactsByL2FromStorage(storage)

    expect(await contacts.findByL2Address("0xabc")).toBeNull()
  })

  it("registerL2 adds a verified aztec-l2 entry", async () => {
    const storage = fakeStorage([])
    const contacts = createContactsByL2FromStorage(storage)

    await contacts.registerL2({ tag: "bob", l2Address: "0xbob" })

    expect(storage.addEntry).toHaveBeenCalledWith({
      name: "bob",
      address: "0xbob",
      addressKind: "aztec-l2",
      tag: "bob",
      verified: true,
    })
  })

  it("swallows a duplicate addEntry throw", async () => {
    const storage = fakeStorage([])
    storage.addEntry = vi.fn(async () => {
      throw new Error("duplicate")
    })
    const contacts = createContactsByL2FromStorage(storage)

    await expect(contacts.registerL2({ tag: "bob", l2Address: "0xbob" })).resolves.toBeUndefined()
  })
})
