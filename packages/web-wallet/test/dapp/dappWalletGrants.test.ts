// @vitest-environment node
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { EventSelector } from "@aztec-labs/stdlib/abi"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import { createDappWallet, DappRequests, type PendingRequest } from "../../src/dapp/dappWallet"
import { ReadGrants } from "@obsidion/wallet-features/flows/dapp/readGrants"

const USER = AztecAddress.fromStringUnsafe("0x" + "01".repeat(32))
const TOKEN = AztecAddress.fromStringUnsafe("0x" + "0a".repeat(32))
const OTHER = AztecAddress.fromStringUnsafe("0x" + "0b".repeat(32))
const PASSKEY_CLOSED = new Error("passkey closed")
const EVENT = { eventSelector: EventSelector.fromString("0x12345678") } as never

/** A connected dapp's adapter over in-memory fakes, with what the user saw and signed. */
function connect({
  passkeyFails = false,
  duringPasskey = () => {},
}: { passkeyFails?: boolean; duringPasskey?: () => void } = {}) {
  const requests = new DappRequests()
  const grants = new ReadGrants()
  const ended = new AbortController()
  const seen = { cards: [] as PendingRequest["request"][], passkeys: 0, reads: 0 }
  let answer: (p: PendingRequest) => void = (p) => p.approve()
  requests.subscribe((pending) => {
    for (const p of pending) {
      seen.cards.push(p.request)
      answer(p)
    }
  })
  const wallet = {
    getPrivateEvents: () => {
      seen.reads++
      return Promise.resolve([])
    },
  } as unknown as ObsidionWallet
  const account = {
    getAddress: () => USER,
    getAuthProvider: () => ({
      createAuthWit: () => {
        seen.passkeys++
        duringPasskey()
        return passkeyFails ? Promise.reject(PASSKEY_CLOSED) : Promise.resolve()
      },
    }),
  } as unknown as ObsidionAccount
  const dapp = createDappWallet("https://dapp.example", "app", {
    wallet,
    account,
    txContext: () => Promise.reject(new Error("no transactions here")),
    runSend: () => Promise.reject(new Error("no transactions here")),
    requests,
    grants,
    log: () => {},
    signal: ended.signal,
  })
  const readEvents = (contract: AztecAddress) =>
    dapp.getPrivateEvents(EVENT, { contractAddress: contract, scopes: [USER] })
  return {
    dapp,
    grants,
    seen,
    ended,
    readEvents,
    answerWith: (a: (p: PendingRequest) => void) => (answer = a),
  }
}

describe("read grants in the dapp adapter", () => {
  it("asks and signs every read when the user does not remember it", async () => {
    const c = connect()
    await c.readEvents(TOKEN)
    await c.readEvents(TOKEN)
    expect(c.seen.cards).toHaveLength(2)
    expect(c.seen.passkeys).toBe(2)
    expect(c.seen.reads).toBe(2)
  })

  it("runs a remembered read again with no card and no passkey, for that contract only", async () => {
    const c = connect()
    c.answerWith((p) => p.approve(true))
    await c.readEvents(TOKEN)
    await c.readEvents(TOKEN)
    await c.readEvents(OTHER)
    expect(c.seen.cards).toHaveLength(2)
    expect(c.seen.passkeys).toBe(2)
    expect(c.seen.reads).toBe(3)
  })

  it("grants nothing when the user revokes while the passkey prompt is open", async () => {
    let revoke = () => {}
    const c = connect({ duringPasskey: () => revoke() })
    revoke = () => c.grants.clear()
    c.answerWith((p) => p.approve(true))
    await c.readEvents(TOKEN)
    expect(c.grants.list()).toEqual([])
    revoke = () => {}
    await c.readEvents(TOKEN)
    expect(c.seen.cards).toHaveLength(2)
    expect(c.seen.reads).toBe(2)
  })

  it("keeps a grant to the session that made it", async () => {
    const first = connect()
    const second = connect()
    first.answerWith((p) => p.approve(true))
    await first.readEvents(TOKEN)
    await second.readEvents(TOKEN)
    expect(second.seen.cards).toHaveLength(1)
    expect(second.seen.passkeys).toBe(1)
  })

  it("grants nothing when the passkey fails", async () => {
    const c = connect({ passkeyFails: true })
    c.answerWith((p) => p.approve(true))
    await expect(c.readEvents(TOKEN)).rejects.toBe(PASSKEY_CLOSED)
    expect(c.grants.list()).toEqual([])
    expect(c.seen.reads).toBe(0)
  })

  it("stops a granted read once the connection ends", async () => {
    const c = connect()
    c.answerWith((p) => p.approve(true))
    await c.readEvents(TOKEN)
    c.ended.abort()
    await expect(c.readEvents(TOKEN)).rejects.toThrow()
    expect(c.seen.reads).toBe(1)
    expect(c.seen.cards).toHaveLength(1)
  })

  it("grants a manifest's explicit read scopes with one card and one passkey", async () => {
    const c = connect()
    const result = await c.dapp.requestCapabilities({
      version: "1.0",
      metadata: { name: "Example", version: "1" },
      capabilities: [
        { type: "accounts", canGet: true },
        { type: "data", privateEvents: { contracts: [TOKEN] } },
      ],
    })
    expect(c.seen.cards.map((r) => r.kind)).toEqual(["grant"])
    expect(c.seen.passkeys).toBe(1)
    await c.readEvents(TOKEN)
    expect(c.seen.cards).toHaveLength(1)
    expect(result.granted).toContainEqual({
      type: "accounts",
      canGet: true,
      accounts: [{ alias: "zk.money", item: USER }],
    })
  })

  it("shows no grant card for every-contract scopes, and a declined grant still answers", async () => {
    const c = connect()
    await c.dapp.requestCapabilities({
      version: "1.0",
      metadata: { name: "Example", version: "1" },
      capabilities: [{ type: "data", privateEvents: { contracts: "*" } }],
    })
    expect(c.seen.cards).toHaveLength(0)

    c.answerWith((p) => p.reject())
    const result = await c.dapp.requestCapabilities({
      version: "1.0",
      metadata: { name: "Example", version: "1" },
      capabilities: [{ type: "data", privateEvents: { contracts: [TOKEN] } }],
    })
    expect(c.grants.list()).toEqual([])
    expect(result.granted).toHaveLength(1)
  })
})
