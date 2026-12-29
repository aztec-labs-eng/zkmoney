/** The contact search's save: what it adds, what drops it, and the failure it leaves. */
import { describe, expect, it } from "vitest"
import type {
  InlineResolveResult,
  RegistryTagResolution,
  StoredContact,
} from "@obsidion/front-core/headless"
import {
  openContactSearchFlow,
  type ContactSearchDeps,
} from "../../../src/flows/contacts/contactSearchFlow"
import { contactSearchTransition } from "../../../src/flows/contacts/contactSearchTransition"

const resolved = (l2Address: string): RegistryTagResolution => ({
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address,
  rollupId: "r1",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  bootstrapOwner: "0x00000000000000000000000000000000000000b0",
})
const FOUND: InlineResolveResult = { tag: "alice", status: "found", address: "0xalice" }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function world(over: Partial<ContactSearchDeps> = {}, saved: StoredContact[] = []) {
  const book: StoredContact[] = [...saved]
  let query = "alice"
  const deps: ContactSearchDeps = {
    resolveFresh: async () => resolved("0xalice"),
    contacts: () => ({
      all: async () => book,
      addEntry: async (entry) => void book.push({ ...entry, id: String(book.length) }),
    }),
    probes: (() => {
      throw new Error("the save reads no probe")
    }) as unknown as ContactSearchDeps["probes"],
    ...over,
  }
  const flow = openContactSearchFlow(deps, () => ({ query }))
  const shown = new AbortController()
  flow.start(shown.signal)
  return { flow, shown, book, type: (next: string) => void (query = next) }
}

describe("the contact search's save", () => {
  it("adds the address a fresh manifest confirms", async () => {
    const w = world()
    expect(await w.flow.save("alice", FOUND)).toEqual({ tag: "alice", address: "0xalice" })
    expect(w.book.map((c) => [c.tag, c.address])).toEqual([["alice", "0xalice"]])
    expect(w.flow.state.get()).toMatchObject({ saving: false, failure: undefined })
  })

  it("opens a contact the book already holds, at its saved address", async () => {
    const held = {
      id: "0",
      name: "Al",
      tag: "alice",
      address: "0xold",
      addressKind: "aztec-l2",
    } as StoredContact
    const w = world({}, [held])
    expect(await w.flow.save("alice", FOUND)).toEqual({ tag: "alice", address: "0xold" })
    expect(w.book).toEqual([held])
  })

  it.each([
    ["contact.changed", { resolveFresh: async () => resolved("0xrotated") }, "changed"],
    [
      "contact.unverified",
      {
        resolveFresh: async () => {
          throw new Error("offline")
        },
      },
      null,
    ],
    [
      "contact.unsaved",
      {
        contacts: () => ({
          all: async () => [],
          addEntry: async () => {
            throw new Error("full")
          },
        }),
      },
      null,
    ],
    [
      "contact.unsaved",
      {
        contacts: () => ({
          all: async () => {
            throw new Error("closed")
          },
          addEntry: async () => {},
        }),
      },
      null,
    ],
  ] as const)("adds nothing and fails as %s", async (code, over, result) => {
    const w = world(over)
    expect(await w.flow.save("alice", FOUND)).toBe(result)
    expect(w.book).toEqual([])
    expect(w.flow.state.get()).toMatchObject({
      saving: false,
      failure: { code, query: "alice", generation: 0 },
    })
  })

  it.each(["edit", "dismiss", "abort"])(
    "adds nothing, and fails with nothing, once an %s lands before the fresh read",
    async (operation) => {
      const fresh = deferred<RegistryTagResolution>()
      const w = world({ resolveFresh: () => fresh.promise })
      const saving = w.flow.save("alice", FOUND)
      expect(w.flow.state.get().saving).toBe(true)
      if (operation === "edit") w.type("bob")
      if (operation === "dismiss") w.flow.cancel()
      if (operation === "abort") w.shown.abort()
      fresh.resolve(resolved("0xalice"))
      expect(await saving).toBeNull()
      expect(w.book).toEqual([])
      expect(w.flow.state.get()).toMatchObject({ saving: false, failure: undefined })
    },
  )

  it("adds the contact when an edit types the same tag back before the fresh read", async () => {
    const fresh = deferred<RegistryTagResolution>()
    const w = world({ resolveFresh: () => fresh.promise })
    const saving = w.flow.save("alice", FOUND)
    w.type("bob")
    w.type("alice")
    fresh.resolve(resolved("0xalice"))
    expect(await saving).toEqual({ tag: "alice", address: "0xalice" })
    expect(w.book.map((c) => [c.tag, c.address])).toEqual([["alice", "0xalice"]])
  })

  it("runs one save at a time", async () => {
    const fresh = deferred<RegistryTagResolution>()
    const w = world({ resolveFresh: () => fresh.promise })
    const first = w.flow.save("alice", FOUND)
    expect(await w.flow.save("alice", FOUND)).toBeNull()
    fresh.resolve(resolved("0xalice"))
    await first
    expect(w.book).toHaveLength(1)
  })

  it("saves only the tag the field holds", async () => {
    const w = world()
    expect(await w.flow.save("bob", { tag: "bob", status: "found", address: "0xbob" })).toBeNull()
    expect(w.book).toEqual([])
  })
})

describe("contactSearchTransition", () => {
  it("drops a failure from before a dismiss", () => {
    const saving = contactSearchTransition({ generation: 0, saving: false }, { type: "saving" })
    const dismissed = contactSearchTransition(saving, { type: "dismissed" })
    expect(
      contactSearchTransition(dismissed, {
        type: "failed",
        code: "contact.unsaved",
        query: "alice",
        generation: 0,
      }),
    ).toBe(dismissed)
  })
})
