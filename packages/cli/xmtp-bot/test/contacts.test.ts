import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { getAddress } from "viem"
import {
  createContacts,
  tagVouched,
  type Contacts,
  type RegistryTagResolution,
} from "@obsidion/front-core/headless"
import { FileStorageAdapter } from "../src/pipeline/fileStorage.ts"
import {
  lookupXmtpBinding,
  resolveRecipient,
  saveScannedContact,
  vouchedTagAt,
} from "../src/contacts.ts"
import { buildHandshakeLink, encodeInline, HANDSHAKE_LINK_BASE_URL } from "../src/handshake.ts"

// A owns @alice; B made the forged link that claims it.
const L2_A = "0x" + "0a".repeat(32)
const XMTP_A = getAddress("0x" + "aa".repeat(20))
const L2_B = "0x" + "0b".repeat(32)
const XMTP_B = getAddress("0x" + "bb".repeat(20))
const OWN_XMTP = getAddress("0x" + "cc".repeat(20))

const RESOLVED_A: RegistryTagResolution = {
  status: "resolved",
  account: "0x00000000000000000000000000000000000000aa",
  l2Address: L2_A,
  rollupId: "sandbox",
  sipaStealthPublicKey: { x: 1n, y: 2n },
  xmtpAddress: XMTP_A,
}

type Registry = RegistryTagResolution | "fails"

const registry = (state: Registry) => async (): Promise<RegistryTagResolution> => {
  if (state === "fails") throw new Error("registry down")
  return state
}

function link(xmtpHandle: string, l2Address: string, uuid: string, tag = "alice"): string {
  return buildHandshakeLink(
    HANDSHAKE_LINK_BASE_URL,
    encodeInline({
      version: "1.0:sandbox",
      kind: "handshake",
      xmtpHandle,
      uuid,
      l2Address,
      tag,
    }),
  )
}

const GENUINE = link(XMTP_A, L2_A, "11111111-1111-4111-8111-111111111111")
const FORGED = link(XMTP_B, L2_B, "22222222-2222-4222-8222-222222222222")
const NOT_FOUND: Registry = { status: "notFound" }

let dir: string
let storage: FileStorageAdapter
let book: Contacts

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "xmtp-bot-contacts-"))
  storage = new FileStorageAdapter(join(dir, "store.json"))
  book = createContacts({ db: storage.db, now: () => Date.now() })
  vi.spyOn(process.stdout, "write").mockImplementation(() => true)
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

const scan = (scanned: string, state: Registry) =>
  saveScannedContact({
    link: scanned,
    contacts: book,
    storage,
    resolveTag: registry(state),
    ownXmtpAddress: OWN_XMTP,
  })

const send = (state: Registry) =>
  resolveRecipient({ recipient: "alice", contacts: book, storage, resolveTag: registry(state) })

describe("scanning a contact link", () => {
  test.each<[string, Registry]>([
    ["resolves to another account", RESOLVED_A],
    ["is on another rollup", { status: "staleRollup" }],
    ["can't be read", "fails"],
  ])("a link whose tag %s is refused and saves nothing", async (_, state) => {
    await expect(scan(FORGED, state)).rejects.toThrow()
    expect(await book.all()).toEqual([])
    expect(await lookupXmtpBinding(storage, "alice")).toBeNull()
  })

  test("a link the Registry confirms is saved vouched, with its inbox", async () => {
    await expect(scan(GENUINE, RESOLVED_A)).resolves.toMatchObject({ xmtpHandle: XMTP_A })
    const [saved] = await book.all()
    expect(saved).toMatchObject({ tag: "alice", address: L2_A })
    expect(tagVouched(saved)).toBe(true)
    expect(await lookupXmtpBinding(storage, "alice")).toBe(XMTP_A)
  })

  test("a link for an unregistered tag is saved, but not vouched", async () => {
    await scan(FORGED, NOT_FOUND)
    const [saved] = await book.all()
    expect(saved).toMatchObject({ tag: "alice", address: L2_B })
    expect(tagVouched(saved)).toBe(false)
  })

  test.each([
    ["another address", FORGED],
    ["A's address with another inbox", link(XMTP_B, L2_A, "44444444-4444-4444-8444-444444444444")],
    ["another address with A's inbox", link(XMTP_A, L2_B, "66666666-6666-4666-8666-666666666666")],
  ])(
    "an unconfirmed link for the tag at %s, after the genuine one, saves nothing",
    async (_, forged) => {
      await scan(GENUINE, NOT_FOUND)
      await expect(scan(forged, NOT_FOUND)).rejects.toThrow()
      expect(await book.all()).toMatchObject([{ tag: "alice", address: L2_A }])
      expect(await lookupXmtpBinding(storage, "alice")).toBe(XMTP_A)
    },
  )

  test("a link at an address the book holds under another tag saves nothing", async () => {
    await scan(link(XMTP_B, L2_B, "55555555-5555-4555-8555-555555555555", "bob"), NOT_FOUND)
    await expect(scan(FORGED, NOT_FOUND)).rejects.toThrow()
    expect(await book.all()).toMatchObject([{ tag: "bob", address: L2_B }])
    expect(await lookupXmtpBinding(storage, "alice")).toBeNull()
  })

  test.each([
    ["another address", FORGED],
    ["the same address", GENUINE],
  ])("a confirmed link vouches for an unconfirmed contact of its tag at %s", async (_, first) => {
    await scan(first, NOT_FOUND)
    await scan(GENUINE, RESOLVED_A)
    const [saved, ...rest] = await book.all()
    expect(rest).toEqual([])
    expect(saved).toMatchObject({ tag: "alice", address: L2_A })
    expect(tagVouched(saved)).toBe(true)
    expect(await lookupXmtpBinding(storage, "alice")).toBe(XMTP_A)
  })

  test.each<[string, string, Registry, string, { tag: string } | null]>([
    ["confirmed", GENUINE, RESOLVED_A, L2_A, { tag: "alice" }],
    ["unconfirmed", FORGED, NOT_FOUND, L2_B, null],
  ])(
    "a scanned tag names its sender's transfers only once the Registry confirmed it (%s)",
    async (_, scanned, state, from, named) => {
      await scan(scanned, state)
      expect(await vouchedTagAt(book, from)).toEqual(named)
    },
  )

  test("the bot's own link saves nothing", async () => {
    await expect(
      scan(link(OWN_XMTP, L2_A, "33333333-3333-4333-8333-333333333333"), RESOLVED_A),
    ).resolves.toBeNull()
    expect(await book.all()).toEqual([])
  })
})

describe("resolving a send's recipient", () => {
  test("a resolved tag reaches the Registry's account, not a scanned contact", async () => {
    await scan(FORGED, NOT_FOUND)
    await expect(send(RESOLVED_A)).resolves.toEqual({
      tag: "alice",
      l2Address: L2_A,
      xmtpAddress: XMTP_A,
    })
  })

  test.each<[string, Registry]>([
    ["is on another rollup", { status: "staleRollup" }],
    ["can't be read", "fails"],
  ])("a tag that %s refuses the send, even with a scanned contact", async (_, state) => {
    await scan(FORGED, NOT_FOUND)
    await expect(send(state)).rejects.toThrow()
  })

  test("an unregistered tag reaches the scanned contact", async () => {
    await scan(FORGED, NOT_FOUND)
    await expect(send(NOT_FOUND)).resolves.toEqual({
      tag: "alice",
      l2Address: L2_B,
      xmtpAddress: XMTP_B,
    })
  })

  test("an unregistered tag with no scanned contact is not found", async () => {
    await expect(send(NOT_FOUND)).rejects.toThrow()
  })
})
