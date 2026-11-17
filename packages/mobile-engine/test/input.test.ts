import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import {
  buildHandshakeLink,
  encodeInline,
  encodeRequestInline,
  memoryStore,
} from "@obsidion/front-core"
import { encodeLinkFragment, encodePaylinkInline, LinkKind } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { inputDestination, type InputAccount } from "../src/app/input"
import type { EngineContacts } from "../src/protocol"

const OWN = `0x${"25".repeat(32)}`
const ADA = `0x${"ad".repeat(32)}`
const CLEO = `0x${"12".repeat(32)}`
const CONNECT = encodeInline({
  version: "1.0:testnet",
  kind: "handshake",
  tag: "cleo",
  l2Address: CLEO,
  xmtpHandle: `0x${"23".repeat(20)}`,
  uuid: "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567",
})
const REQUEST = encodeRequestInline({
  requestId: `0x${"0a".repeat(32)}`,
  requesterTag: "ada",
  amountAtomic: 1_000_000n,
  networkId: "0xrollup",
  tokenAddress: `0x${"1b".repeat(32)}`,
})
const PAYLINK = encodePaylinkInline({
  secret: new Fr(1n),
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
})
const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
const SHORT_PAYLINK = encodeLinkFragment(LinkKind.Paylink, seed)
const SHORT_REQUEST = encodeLinkFragment(LinkKind.Request, seed)

const book: EngineContacts = {
  all: [{ tag: "ada", name: "Ada", address: ADA }],
  recent: [],
  complete: true,
}
const account: InputAccount = {
  address: OWN,
  tag: "bob",
  contacts: {
    list: memoryStore(book).readonly,
    addContact: () => Promise.resolve("added"),
    renameContact: () => Promise.resolve(null),
    removeContact: () => Promise.resolve(null),
  },
}

describe("inputDestination", () => {
  it.each([
    [`https://zk.money/link#${PAYLINK}`, { kind: "paylink" }],
    [`https://paylink.zk.money/claim#${PAYLINK}`, { kind: "paylink" }],
    [PAYLINK, { kind: "paylink" }],
    [`https://zk.money/p#${SHORT_PAYLINK}`, { kind: "paylink" }],
    [SHORT_PAYLINK, { kind: "paylink" }],
    [`https://wallet.zk.money/request#${REQUEST}`, { kind: "request" }],
    [REQUEST, { kind: "request" }],
    [`https://zk.money/r#${SHORT_REQUEST}`, { kind: "request" }],
    [SHORT_REQUEST, { kind: "request" }],
    ["https://wallet.zk.money/pay/cleo", { kind: "pay", tag: "cleo", request: false }],
    [`https://wallet.zk.money/pay/cleo#${REQUEST}`, { kind: "pay", tag: "cleo", request: true }],
    ["https://cleo.zk.money", { kind: "pay", tag: "cleo", request: false }],
    [buildHandshakeLink("https://wallet.zk.money", CONNECT), { kind: "connect" }],
    ["@ada", { kind: "contact", tag: "ada" }],
    [ADA, { kind: "contact", tag: "ada" }],
    ["@Cleo", { kind: "search", tag: "cleo" }],
    ["", { kind: "error", reason: "empty" }],
    ["@bob", { kind: "error", reason: "ownTag" }],
    ["https://wallet.zk.money/pay/bob", { kind: "error", reason: "ownTag" }],
    [OWN, { kind: "error", reason: "ownAddress" }],
    ["https://wallet.zk.money/connect", { kind: "error", reason: "incompleteConnect" }],
    [`https://wallet.zk.money/pay/cleo#${PAYLINK}`, { kind: "error", reason: "invalidPay" }],
    ["0x1234", { kind: "error", reason: "invalidAddress" }],
    [CLEO, { kind: "error", reason: "unknownAddress" }],
    ["https://paylink.zk.money/claim#garbage", { kind: "error", reason: "unsupported" }],
    ["javascript:alert(1)", { kind: "error", reason: "unsupported" }],
  ])("reads %s against the signed-in account", async (text, destination) => {
    const reply = await inputDestination(text, account)
    expect(reply).toEqual(destination)
    for (const secret of [PAYLINK, REQUEST, SHORT_PAYLINK, SHORT_REQUEST, CONNECT]) {
      expect(JSON.stringify(reply).includes(secret)).toBe(false)
    }
  })

  it.each([
    ["@bob", { kind: "search", tag: "bob" }],
    ["@ada", { kind: "search", tag: "ada" }],
    [OWN, { kind: "error", reason: "unknownAddress" }],
    [`https://zk.money/p#${SHORT_PAYLINK}`, { kind: "paylink" }],
  ])("reads %s with no account signed in", async (text, destination) => {
    expect(await inputDestination(text, undefined)).toEqual(destination)
  })
})
