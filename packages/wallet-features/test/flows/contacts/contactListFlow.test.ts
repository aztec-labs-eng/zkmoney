/** The contacts list's flow: which tag sets it reads, and which answers it keeps. */
import { describe, expect, it } from "vitest"
import { memoryStore, type RecordSet, type StoredContact } from "@obsidion/front-core/headless"
import { openContactListFlow } from "../../../src/flows/contacts/contactListFlow"

const l2 = (tag: string, address = `0x${tag}`): StoredContact => ({
  id: tag,
  name: tag,
  tag,
  address,
})
const l1: StoredContact = { id: "w", name: "Wallet", address: "0xw", addressKind: "ethereum-l1" }
const loaded = (records: StoredContact[]): RecordSet<StoredContact> => ({
  records,
  loaded: true,
  failed: false,
})

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => (resolve = yes))
  return { promise, resolve }
}

function world(records: StoredContact[]) {
  const book = memoryStore(loaded(records))
  const reads: { tags: readonly string[]; answer: ReturnType<typeof deferred<string[]>> }[] = []
  const flow = openContactListFlow({
    book: book.readonly,
    notUpgraded: (tags) => {
      const answer = deferred<string[]>()
      reads.push({ tags, answer })
      return answer.promise
    },
  })
  const answer = async (i: number, notUpgraded: string[]) => {
    reads[i].answer.resolve(notUpgraded)
    await reads[i].answer.promise
  }
  return { book, reads, flow, answer, shown: () => [...flow.state.get().notUpgraded] }
}

describe("the contacts list's flow", () => {
  it("reads the book's L2 tags once per set", async () => {
    const w = world([l2("alice"), l2("Bob"), l1])
    w.flow.start(new AbortController().signal)
    expect(w.reads.map((r) => r.tags)).toEqual([["alice", "bob"]])
    w.book.set(loaded([l2("alice", "0xmoved"), l2("Bob"), l1]))
    expect(w.reads).toHaveLength(1)
    await w.answer(0, ["alice"])
    expect(w.shown()).toEqual(["alice"])
    w.book.set(loaded([l2("alice"), l2("Bob"), l2("carol")]))
    expect(w.reads.map((r) => r.tags)).toEqual([
      ["alice", "bob"],
      ["alice", "bob", "carol"],
    ])
  })

  it("reads nothing for a book with no L2 contact", () => {
    const w = world([l1])
    w.flow.start(new AbortController().signal)
    expect(w.reads).toEqual([])
  })

  it("drops the answer for a set the book has left", async () => {
    const w = world([l2("alice")])
    w.flow.start(new AbortController().signal)
    w.book.set(loaded([l2("alice"), l2("carol")]))
    await w.answer(0, ["alice"])
    expect(w.shown()).toEqual([])
    await w.answer(1, ["carol"])
    expect(w.shown()).toEqual(["carol"])
  })

  it("keeps no answer and reads no set once the list goes", async () => {
    const w = world([l2("alice")])
    const shown = new AbortController()
    w.flow.start(shown.signal)
    shown.abort()
    await w.answer(0, ["alice"])
    w.book.set(loaded([l2("alice"), l2("carol")]))
    expect(w.shown()).toEqual([])
    expect(w.reads).toHaveLength(1)
  })

  it("reads the set again when a StrictMode replay starts it again", async () => {
    const w = world([l2("alice")])
    const first = new AbortController()
    w.flow.start(first.signal)
    first.abort()
    w.flow.start(new AbortController().signal)
    expect(w.reads).toHaveLength(2)
    await w.answer(1, ["alice"])
    expect(w.shown()).toEqual(["alice"])
  })
})
