/** A contact visit's flow: when it asks the Registry, and what it keeps of the answer. */
import { describe, expect, it, vi } from "vitest"
import {
  memoryStore,
  type Contact,
  type RecordSet,
  type StoredContact,
} from "@obsidion/front-core/headless"
import { openContactLookupFlow } from "../../../src/flows/contacts/contactLookupFlow"

const alice: StoredContact = { id: "1", name: "Alice", tag: "alice", address: "0xalice" }
const unsaved: Contact = { name: "bob", tag: "bob", address: "0xbob" }
const book = (loaded: boolean, records: StoredContact[] = []): RecordSet<StoredContact> => ({
  records,
  loaded,
  failed: false,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function world(idOrTag: string, held: RecordSet<StoredContact>) {
  const store = memoryStore(held)
  const asks: ReturnType<typeof deferred<Contact | null>>[] = []
  const flow = openContactLookupFlow({
    book: store.readonly,
    idOrTag,
    lookUp: () => {
      const ask = deferred<Contact | null>()
      asks.push(ask)
      return ask.promise
    },
  })
  return { store, asks, flow, s: () => flow.state.get() }
}

describe("a contact visit's lookup", () => {
  it("asks nothing for a contact the book holds", () => {
    const w = world("alice", book(true, [alice]))
    w.flow.start(new AbortController().signal)
    expect(w.s()).toMatchObject({ first: alice, lookingUp: false })
    expect(w.asks).toEqual([])
  })

  it("waits for the book, then asks once for a contact it held nobody for", async () => {
    const w = world("bob", book(false))
    w.flow.start(new AbortController().signal)
    expect(w.asks).toEqual([])
    w.store.set(book(true, [alice]))
    w.store.set(book(true, [alice, { ...alice, id: "2", tag: "carol" }]))
    expect(w.asks).toHaveLength(1)
    expect(w.s()).toMatchObject({ first: null, lookingUp: true })
    w.asks[0].resolve(unsaved)
    await w.asks[0].promise
    expect(w.s()).toEqual({ first: null, unsaved, lookingUp: false, lookupFailed: false })
  })

  it("asks nothing when the visit ends before the book loads", () => {
    const w = world("bob", book(false))
    const shown = new AbortController()
    w.flow.start(shown.signal)
    shown.abort()
    w.store.set(book(true, [alice]))
    expect(w.asks).toEqual([])
  })

  it("shows a failed ask as failed", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const w = world("bob", book(true))
    w.flow.start(new AbortController().signal)
    w.asks[0].reject(new Error("offline"))
    await expect(w.asks[0].promise).rejects.toThrow("offline")
    expect(w.s()).toEqual({ first: null, unsaved: null, lookingUp: false, lookupFailed: true })
    warn.mockRestore()
  })

  it("drops an answer that lands after the visit ends", async () => {
    const w = world("bob", book(true))
    const shown = new AbortController()
    w.flow.start(shown.signal)
    shown.abort()
    w.asks[0].resolve(unsaved)
    await w.asks[0].promise
    expect(w.s().unsaved).toBeUndefined()
  })

  it("keeps the book's first answer and asks again when a StrictMode replay drops the ask", async () => {
    const w = world("alice", book(true))
    const first = new AbortController()
    w.flow.start(first.signal)
    first.abort()
    w.store.set(book(true, [alice]))
    w.flow.start(new AbortController().signal)
    expect(w.s().first).toBeNull()
    expect(w.asks).toHaveLength(2)
    w.asks[1].resolve(unsaved)
    await w.asks[1].promise
    w.flow.start(new AbortController().signal)
    expect(w.asks).toHaveLength(2)
  })
})
