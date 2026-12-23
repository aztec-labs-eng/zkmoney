import {
  createContacts,
  encodeInline,
  encodeRequestInline,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { readScan } from "../src/app/scan"

const OWN = `0x${"25".repeat(32)}`
const BOB = `0x${"b0".repeat(32)}`
const PAYLINK = encodeLinkFragment(LinkKind.Paylink, new Uint8Array(16).fill(1))
const SPLIT = encodeLinkFragment(LinkKind.Split, new Uint8Array(16).fill(2))
const REQUEST = encodeRequestInline({
  requestId: `0x${"01".repeat(32)}`,
  requesterTag: "alice",
  amountAtomic: 1000000n,
  networkId: "0xrollup",
  tokenAddress: `0x${"1b".repeat(32)}`,
})

const CONNECT = encodeInline({
  version: "1.0:testnet",
  kind: "handshake",
  tag: "alice",
  bootstrapOwner: `0x${"23".repeat(20)}`,
  l2Address: `0x${"12".repeat(32)}`,
  uuid: "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567",
})

async function read(text: string) {
  const book = createContacts({ db: openDatabase(memoryBackend()), now: () => 1 })
  await book.addEntry({ name: "bob", tag: "bob", address: BOB })
  return readScan(text, { ownTag: "ada", ownL2Address: OWN, contacts: await book.all() })
}

describe("readScan", () => {
  it.each([
    ["alice", { kind: "searchTag", tag: "alice" }],
    ["https://alice.zk.money", { kind: "pay", tag: "alice" }],
    [
      `https://wallet.zk.money/pay/alice#${REQUEST}`,
      { kind: "request", fragment: REQUEST, tag: "alice" },
    ],
    [`https://wallet.zk.money/link#${PAYLINK}`, { kind: "paylink", fragment: PAYLINK }],
    [REQUEST, { kind: "request", fragment: REQUEST }],
    [`https://zk.money/s#${SPLIT}`, { kind: "split", fragment: SPLIT }],
    [SPLIT, { kind: "split", fragment: SPLIT }],
    [`https://wallet.zk.money/connect#${CONNECT}`, { kind: "connect", packet: CONNECT }],
    ["bob", { kind: "contact", id: "bob" }],
    [BOB, { kind: "contact", id: "bob" }],
  ])("reads %s as the web wallet routes it", async (text, reading) => {
    expect(await read(text)).toEqual(reading)
  })

  it.each([
    ["", "empty"],
    ["ada", "ownTag"],
    [OWN, "ownAddress"],
    [`0x${"c1".repeat(32)}`, "notContact"],
    ["0x123", "badAddress"],
    ["https://wallet.zk.money/pay/-alice", "badPay"],
    ["https://wallet.zk.money/connect#broken!", "badConnect"],
    ["not a code!", "unsupported"],
  ])("refuses %j as %s", async (text, reason) => {
    expect(await read(text)).toEqual({ kind: "error", reason })
  })
})
