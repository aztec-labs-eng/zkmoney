import { beforeEach, describe, expect, it } from "vitest"
import {
  IssuedConnectStorage,
  decodeInline,
  parseConnectLink,
  type IStorageAdapter,
} from "@obsidion/front-core"
import { deriveXmtpSigner } from "@obsidion/sdk"
import { mintMyConnectLink } from "../src/features/contacts/myCode"

/** Map-backed adapter so the mint drives the real IssuedConnectStorage without a browser. */
class MemoryAdapter implements IStorageAdapter {
  private map = new Map<string, string>()
  async getItem(key: string) {
    return this.map.get(key) ?? null
  }
  async setItem(key: string, value: string) {
    this.map.set(key, value)
  }
  async removeItem(key: string) {
    this.map.delete(key)
  }
  async clear() {
    this.map.clear()
  }
}

const UUID = "a1b2c3d4-e5f6-4a7b-89ab-cdef01234567"
const MSK = { toBigInt: () => 0x1234abcdn }
const L2_ADDRESS = "0x" + "2".repeat(64)

const deps = (store: IssuedConnectStorage, overrides: object = {}) => ({
  ownTag: "alice",
  masterSecret: MSK,
  chain: "testnet",
  l2Address: L2_ADDRESS,
  record: (uuid: string) => store.recordHandshake(uuid),
  uuid: () => UUID,
  now: () => 1_753_000_000_000,
  ...overrides,
})

describe("mintMyConnectLink", () => {
  let store: IssuedConnectStorage

  beforeEach(() => {
    IssuedConnectStorage.resetForTests()
    store = IssuedConnectStorage.get(new MemoryAdapter())
  })

  it("records the uuid only after a successful encode", async () => {
    await mintMyConnectLink(deps(store))
    expect(await store.lookup(UUID)).not.toBeNull()
  })

  it("leaves no local record when the encode fails", async () => {
    await expect(mintMyConnectLink(deps(store, { chain: "not-a-chain" }))).rejects.toThrow()
    expect(await store.lookup(UUID)).toBeNull()
  })

  it("packet round-trips through decodeInline", async () => {
    const link = await mintMyConnectLink(deps(store))
    const parsed = parseConnectLink(link)
    expect(parsed).not.toBeNull()
    const packet = decodeInline(parsed!.packet)
    expect(packet).toMatchObject({
      version: "1.0:testnet",
      kind: "handshake",
      uuid: UUID,
      l2Address: L2_ADDRESS,
      xmtpHandle: deriveXmtpSigner(MSK.toBigInt()).address,
    })
  })

  it("minted link parses with the sharer's tag recovered from the host label", async () => {
    const link = await mintMyConnectLink(deps(store))
    expect(parseConnectLink(link)?.name).toBe("alice")
    // Name-less mint collapses to the bare host; the parser returns no name.
    const anonymous = await mintMyConnectLink(deps(store, { ownTag: undefined }))
    expect(parseConnectLink(anonymous)).toEqual({ packet: parseConnectLink(anonymous)!.packet })
  })
})
