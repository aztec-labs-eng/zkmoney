// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { encodeLinkFragment, encodePaylinkInline, LinkKind } from "@obsidion/sdk"
import {
  classifyInput,
  type ClassifyInputDeps,
  type InputDestination,
  type PreviewConnect,
} from "../../src/core/handshake/classifyInput"
import { buildHandshakeLink } from "../../src/core/handshake/connectLink"
import { encodeInline } from "../../src/core/handshake/handshakeInlineCodec"
import { encodeRequestInline } from "../../src/core/paymentRequest/requestInlineCodec"
import type { Contact } from "../../src/engine/contacts"

const PEER_L2 = `0x${"12".repeat(32)}`
const PEER_L1 = `0x${"23".repeat(20)}`
const CONNECT = encodeInline({
  version: "1.0:testnet",
  kind: "handshake",
  tag: "alice",
  l2Address: PEER_L2,
  xmtpHandle: PEER_L1,
  uuid: "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567",
})
const CONNECT_LINK = buildHandshakeLink("https://wallet.staging.zk.money", CONNECT)
const REQUEST = encodeRequestInline({
  requestId: `0x${"0a".repeat(32)}`,
  requesterTag: "alice",
  amountAtomic: 1_000_000n,
  networkId: "0xrollup",
  tokenAddress: `0x${"1b".repeat(32)}`,
})
const paylink = {
  secret: new Fr(1n),
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
} satisfies Parameters<typeof encodePaylinkInline>[0]
const PAYLINK = encodePaylinkInline(paylink)
const EMAIL_PAYLINK = encodePaylinkInline({ ...paylink, paylinkType: "paylinkEmail" })
const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
const SHORT_PAYLINK = encodeLinkFragment(LinkKind.Paylink, seed)
const SHORT_REQUEST = encodeLinkFragment(LinkKind.Request, seed)

const OWN_L2 = `0x${"25".repeat(32)}`
const deps: ClassifyInputDeps = { ownTag: "bob", ownL2Address: OWN_L2, contacts: [] }
const answering =
  (kind: "confirm" | "self-scan" | "error"): PreviewConnect =>
  async () => ({ kind })
const refused = (reason: string) => ({ kind: "error", reason })

describe("classifyInput", () => {
  it.each([
    [`https://paylink.zk.money/claim#${PAYLINK}`, PAYLINK],
    [`https://wallet.zk.money/link#${PAYLINK}`, PAYLINK],
    [` ${PAYLINK} `, PAYLINK],
    [`https://paylink.zk.money/claim#${EMAIL_PAYLINK}`, EMAIL_PAYLINK],
    [`https://zk.money/p#${SHORT_PAYLINK}`, SHORT_PAYLINK],
    [`https://wallet.zk.money/link#${SHORT_PAYLINK}`, SHORT_PAYLINK],
    [SHORT_PAYLINK, SHORT_PAYLINK],
  ])("opens a paylink from %s", async (text, fragment) => {
    expect(await classifyInput(text, deps)).toEqual({ kind: "paylink", fragment })
  })

  it.each([
    [`https://paylink.zk.money/request#${REQUEST}`, REQUEST],
    [REQUEST, REQUEST],
    [`https://zk.money/r#${SHORT_REQUEST}`, SHORT_REQUEST],
    [`https://wallet.zk.money/request#${SHORT_REQUEST}`, SHORT_REQUEST],
    [SHORT_REQUEST, SHORT_REQUEST],
  ])("opens a request from %s", async (text, fragment) => {
    expect(await classifyInput(text, deps)).toEqual({ kind: "request", fragment })
  })

  it.each([
    ["https://wallet.zk.money/pay/alice", { kind: "pay", tag: "alice" }],
    ["https://wallet.staging.zk.money/pay/Alice/", { kind: "pay", tag: "alice" }],
    [
      `https://wallet.zk.money/pay/alice#${REQUEST}`,
      { kind: "pay", tag: "alice", fragment: REQUEST },
    ],
    ["https://alice.zk.money", { kind: "pay", tag: "alice" }],
    ["https://alice.zk.money/", { kind: "pay", tag: "alice" }],
  ])("opens the pay page for %s", async (text, destination) => {
    expect(await classifyInput(text, deps)).toEqual(destination)
  })

  it.each([
    "https://wallet.zk.money/pay/",
    "https://wallet.zk.money/pay/alice/x",
    "https://wallet.zk.money/pay/alice?amount=5",
    `https://wallet.zk.money/pay/alice#${PAYLINK}`,
    `https://zk.money/pay/alice#${SHORT_REQUEST}`,
    "https://wallet.zk.money/pay/-alice",
  ])("refuses a malformed pay link: %s", async (text) => {
    expect(await classifyInput(text, deps)).toEqual(refused("invalidPay"))
  })

  it("opens a connect link unchecked when no preview is plugged in", async () => {
    expect(await classifyInput(CONNECT_LINK, deps)).toEqual({ kind: "connect", packet: CONNECT })
  })

  it.each([
    ["confirm", { kind: "connect", packet: CONNECT }],
    ["self-scan", refused("ownConnect")],
    ["error", refused("invalidConnect")],
  ] as const)("follows the connect preview's %s", async (kind, destination) => {
    expect(await classifyInput(CONNECT_LINK, { ...deps, previewConnect: answering(kind) })).toEqual(
      destination,
    )
  })

  it.each([
    `https://wallet.zk.money/connect#${PAYLINK}`,
    `https://wallet.zk.money/connect#${REQUEST}`,
    "https://wallet.zk.money/connect#AA",
  ])("never opens a connect link's packet as another link: %s", async (text) => {
    const previewConnect = answering("error")
    expect(await classifyInput(text, { ...deps, previewConnect })).toEqual(
      refused("invalidConnect"),
    )
  })

  it.each([
    "https://wallet.zk.money/connect#broken!",
    "https://wallet.zk.money/connect",
    "https://evil.example/connect#AAAA",
  ])("refuses an incomplete connect link: %s", async (text) => {
    expect(await classifyInput(text, deps)).toEqual(refused("incompleteConnect"))
  })

  it.each(["@ALICE", "alice.zk.money", "zkmoney/pay/me/alice", "alice"])(
    "searches for an unsaved tag: %s",
    async (text) => {
      expect(await classifyInput(text, deps)).toEqual({ kind: "search", tag: "alice" })
    },
  )

  it("opens a saved tag's contact", async () => {
    const contact: Contact = { name: "Alice", tag: "alice", address: PEER_L2 }
    expect(await classifyInput("@alice", { ...deps, contacts: [contact] })).toEqual({
      kind: "contact",
      contact,
    })
  })

  it("opens a saved L1 address's contact", async () => {
    const contact: Contact = { name: "Wallet", address: PEER_L1, addressKind: "ethereum-l1" }
    expect(await classifyInput(PEER_L1, { ...deps, contacts: [contact] })).toEqual({
      kind: "contact",
      contact,
    })
  })

  it.each([PEER_L1, PEER_L2])("refuses an address no contact holds: %s", async (text) => {
    expect(await classifyInput(text, deps)).toEqual(refused("unknownAddress"))
  })

  it.each([
    {
      name: "Deleted wallet",
      address: PEER_L1,
      addressKind: "ethereum-l1",
      l1Wallet: { provider: "manual", deletedAt: 123 },
    },
    { name: "Mint", tag: "alice", address: `0x${"00".repeat(32)}` },
    { name: "Pending", tag: "alice", address: PEER_L2, addressKind: "pending-handshake" },
  ] as Contact[])("does not treat hidden directory entry $name as saved", async (contact) => {
    const hidden = { ...deps, contacts: [contact] }
    expect(await classifyInput(contact.address, hidden)).toEqual(refused("unknownAddress"))
    if (contact.tag) {
      expect(await classifyInput(`@${contact.tag}`, hidden)).toEqual({
        kind: "search",
        tag: contact.tag,
      })
    }
  })

  it.each([
    ["@bob", "ownTag"],
    ["https://wallet.zk.money/pay/bob", "ownTag"],
    ["https://bob.zk.money", "ownTag"],
    [OWN_L2, "ownAddress"],
  ])("refuses the account's own %s", async (text, reason) => {
    expect(await classifyInput(text, deps)).toEqual(refused(reason))
  })

  it("classifies with no own identity when no account is signed in", async () => {
    expect(await classifyInput("@bob", { contacts: [] })).toEqual({ kind: "search", tag: "bob" })
  })

  it.each([
    ["", "empty"],
    ["   ", "empty"],
    ["0x1234", "invalidAddress"],
    ["https://example.com", "unsupported"],
    ["javascript:alert(1)", "unsupported"],
    ["https://wallet.zk.money/not-connect#invalid", "unsupported"],
    ["https://paylink.zk.money/claim#garbage", "unsupported"],
    ["#", "unsupported"],
    ["not a payload", "unsupported"],
    ["@bad.tag", "unsupported"],
  ])("refuses junk: %j", async (text, reason) => {
    expect(await classifyInput(text, deps)).toEqual(refused(reason))
  })

  describe("logging", () => {
    afterEach(() => vi.restoreAllMocks())

    it("never logs the text it classifies", async () => {
      const logged: unknown[][] = []
      for (const level of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args))
      }
      const texts = [
        `https://paylink.zk.money/claim#${PAYLINK}`,
        `https://paylink.zk.money/request#${REQUEST}`,
        `https://zk.money/p#${SHORT_PAYLINK}`,
        CONNECT_LINK,
        `https://wallet.zk.money/pay/alice#${PAYLINK}`,
      ]
      const found: InputDestination[] = []
      for (const text of texts) found.push(await classifyInput(text, deps))
      const printed = logged
        .flat()
        .map((arg) => (arg instanceof Error ? `${arg.message}${arg.stack}` : String(arg)))
      for (const secret of [PAYLINK, REQUEST, SHORT_PAYLINK, CONNECT]) {
        expect(printed.some((line) => line.includes(secret))).toBe(false)
      }
      expect(found.map((destination) => destination.kind)).toEqual([
        "paylink",
        "request",
        "paylink",
        "connect",
        "error",
      ])
    })
  })
})
