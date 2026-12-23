import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { decodeInline, encodeInline, type Contact } from "@obsidion/front-core"
import {
  CONNECT_STASH_KEY,
  captureConnectStash,
  hasConnectStash,
  stashInboundConnect,
  takeConnectStash,
} from "@obsidion/wallet-features/connectStash"
import {
  confirmConnect,
  previewConnect,
  stashToPayload,
} from "@obsidion/wallet-features/flows/contacts/connectReceive"
import { tabStash } from "../../../src/platform/storage/tabStash"
import { fakeTabStash } from "../../support/tabStash"

/* ----------------------------- fixtures / fakes ---------------------------- */

const UUID = "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567"
const PEER_OWNER = "0x" + "ab".repeat(20)
const PEER_L2 = "0x" + "2".repeat(64)
const OWN_L2 = "0x" + "3".repeat(64)

function packet(overrides: object = {}): string {
  return encodeInline({
    version: "1.0:testnet",
    kind: "handshake",
    bootstrapOwner: PEER_OWNER,
    uuid: UUID,
    l2Address: PEER_L2,
    tag: "alice",
    ...overrides,
  })
}

const loc = (over: object = {}) => ({
  pathname: "/connect",
  hash: `#${packet()}`,
  ...over,
})

const previewDeps = (over: object = {}) => ({
  decodeInline,
  verifyTag: async () => ({
    status: "resolved" as const,
    l2Address: PEER_L2,
    bootstrapOwner: PEER_OWNER,
  }),
  ownTag: "bob",
  ownL2Address: OWN_L2,
  ...over,
})

async function previewOf(payload: string, over: object = {}) {
  const result = await previewConnect(payload, previewDeps(over))
  if (result.kind !== "confirm") throw new Error(`expected confirm, got ${result.kind}`)
  return result.preview
}

/* --------------------------------- stash ---------------------------------- */

describe("connect stash (AE6)", () => {
  it("captures the fragment pre-gate and is consumed once", () => {
    const store = fakeTabStash()
    expect(captureConnectStash(loc(), store)).toBe(true)
    expect(hasConnectStash(store)).toBe(true)

    // Simulated gate redirect: nothing else touches the store; the stash survives.
    const stash = takeConnectStash(store)
    expect(stash).toEqual({ hash: `#${packet()}` })
    // Consume-once: a second read finds nothing.
    expect(takeConnectStash(store)).toBeNull()
    expect(hasConnectStash(store)).toBe(false)
  })

  it("does not capture without a fragment or off the /connect path", () => {
    const store = fakeTabStash()
    expect(captureConnectStash(loc({ hash: "" }), store)).toBe(false)
    expect(captureConnectStash(loc({ pathname: "/contacts" }), store)).toBe(false)
    expect(store.get(CONNECT_STASH_KEY)).toBeNull()
  })
})

describe("stashInboundConnect", () => {
  afterEach(() => {
    sessionStorage.clear()
    history.replaceState(null, "", "/")
  })

  it("stashes the tab's /connect fragment and drops it from the URL, keeping the query", () => {
    history.replaceState(null, "", `/connect?ref=qr#${packet()}`)
    stashInboundConnect(location, history, tabStash)
    expect(location.pathname + location.search + location.hash).toBe("/connect?ref=qr")
    expect(takeConnectStash(tabStash)).toEqual({ hash: `#${packet()}` })
  })

  it("leaves any other URL and the stash alone", () => {
    history.replaceState(null, "", "/contacts#section")
    stashInboundConnect(location, history, tabStash)
    expect(location.hash).toBe("#section")
    expect(hasConnectStash(tabStash)).toBe(false)
  })
})

/* -------------------------------- preview ---------------------------------- */

describe("previewConnect", () => {
  const payload = () => stashToPayload({ hash: `#${packet()}` })

  it("decodes and verifies without writing anything", async () => {
    const preview = await previewOf(payload())
    expect(preview.verified).toBe(true)
    expect(preview.pending).toBe(false)
    expect(preview.contact).toMatchObject({ tag: "alice", address: PEER_L2, provenance: "qr-scan" })
    expect(preview.packet.uuid).toBe(UUID)
  })

  it("rejects a registry mismatch as unsafe", async () => {
    const result = await previewConnect(payload(), {
      ...previewDeps(),
      verifyTag: async () => ({ status: "resolved" as const, l2Address: "0x" + "9".repeat(64) }),
    })
    expect(result).toEqual({ kind: "error", code: "connect.tagMismatch" })
  })

  it("an unregistered tag proceeds unverified", async () => {
    const preview = await previewOf(payload(), {
      verifyTag: async () => ({ status: "notFound" as const }),
    })
    expect(preview.verified).toBe(false)
  })

  it("refuses when the registry read fails, so the user can try again", async () => {
    const result = await previewConnect(payload(), {
      ...previewDeps(),
      verifyTag: async () => {
        throw new Error("network")
      },
    })
    expect(result).toMatchObject({ kind: "error", code: "connect.unchecked" })
  })

  it("a tag-less packet stays unverified with no tag", async () => {
    const verifyTag = vi.fn()
    const preview = await previewOf(stashToPayload({ hash: `#${packet({ tag: undefined })}` }), {
      verifyTag,
    })
    expect(verifyTag).not.toHaveBeenCalled()
    expect(preview.verified).toBe(false)
    expect(preview.contact.tag).toBeUndefined()
  })

  it("detects a self-scan by own L2 address or own tag", async () => {
    expect(await previewConnect(payload(), previewDeps({ ownL2Address: PEER_L2 }))).toEqual({
      kind: "self-scan",
    })
    expect(await previewConnect(payload(), previewDeps({ ownTag: "Alice" }))).toEqual({
      kind: "self-scan",
    })
  })

  it("maps garbage payloads and packets to the invalid error", async () => {
    expect(await previewConnect("https://example.com/nope", previewDeps())).toEqual({
      kind: "error",
      code: "connect.invalid",
    })
    expect(await previewConnect(stashToPayload({ hash: "#AAAA" }), previewDeps())).toEqual({
      kind: "error",
      code: "connect.invalid",
    })
  })

  it("a packet with no L2 address anywhere previews as pending-handshake", async () => {
    const preview = await previewOf(
      stashToPayload({ hash: `#${packet({ l2Address: undefined })}` }),
      { verifyTag: async () => ({ status: "notFound" as const }) },
    )
    expect(preview.pending).toBe(true)
    expect(preview.contact.addressKind).toBe("pending-handshake")
  })
})

/* ------------------------------ confirm (AE10) ------------------------------ */

describe("confirmConnect", () => {
  let contacts: Contact[]

  beforeEach(() => {
    contacts = []
  })

  const confirmDeps = (over: object = {}) => ({
    mergeContact: async (entry: Contact) => {
      contacts.push(entry)
      return entry
    },
    ...over,
  })

  it("confirm writes the contact", async () => {
    const preview = await previewOf(stashToPayload({ hash: `#${packet()}` }))
    const result = await confirmConnect(preview, confirmDeps())

    expect(result).toMatchObject({ kind: "added", navigateId: "alice", pending: false })
    expect(contacts).toHaveLength(1)
  })

  it("a failed add reports an error", async () => {
    const preview = await previewOf(stashToPayload({ hash: `#${packet()}` }))
    const result = await confirmConnect(
      preview,
      confirmDeps({
        mergeContact: async () => {
          throw new Error("storage down")
        },
      }),
    )
    expect(result).toEqual({ kind: "error", code: "contact.unsaved" })
  })

  it("a stored contact under another tag is a conflict: nothing added", async () => {
    const preview = await previewOf(stashToPayload({ hash: `#${packet()}` }))
    const existing: Contact = { name: "old-tag", tag: "old-tag", address: PEER_L2, autoAdded: true }
    const result = await confirmConnect(
      preview,
      confirmDeps({ mergeContact: async () => existing }),
    )
    expect(result).toEqual({ kind: "conflict", contact: existing })
  })

  it("a pending-handshake confirm navigates by the pending row's id", async () => {
    const preview = await previewOf(
      stashToPayload({ hash: `#${packet({ l2Address: undefined })}` }),
      { verifyTag: async () => ({ status: "notFound" as const }) },
    )
    const result = await confirmConnect(preview, confirmDeps())
    expect(result).toMatchObject({ kind: "added", pending: true, navigateId: "alice" })
  })
})
