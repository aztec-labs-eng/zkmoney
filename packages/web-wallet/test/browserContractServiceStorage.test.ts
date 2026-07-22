import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { CachedOxideTuple, Network } from "@obsidion/sdk"
import { beforeEach, describe, expect, it } from "vitest"
import { BrowserContractServiceStorage } from "../src/platform/contracts/BrowserContractServiceStorage"

const ADDR_A = AztecAddress.fromStringUnsafe(`0x${"11".repeat(32)}`)
const ADDR_B = AztecAddress.fromStringUnsafe(`0x${"22".repeat(32)}`)
const NAME = "token" as Parameters<BrowserContractServiceStorage["setContractAddress"]>[0]

describe("BrowserContractServiceStorage", () => {
  beforeEach(() => localStorage.clear())

  it("round-trips contract addresses", async () => {
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    await storage.setContractAddress(NAME, ADDR_A)
    expect((await storage.getContractAddress(NAME))?.toString()).toBe(ADDR_A.toString())
    expect((await storage.getContractAddressMap()).get(NAME)?.toString()).toBe(ADDR_A.toString())
  })

  it("scopes caches per network", async () => {
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    await storage.setContractAddress(NAME, ADDR_A)
    storage.switchNetwork(Network.TESTNET)
    expect(await storage.getContractAddress(NAME)).toBeNull()
    await storage.setContractAddress(NAME, ADDR_B)
    storage.switchNetwork(Network.SANDBOX)
    expect((await storage.getContractAddress(NAME))?.toString()).toBe(ADDR_A.toString())
  })

  it("persists across instances (localStorage-backed)", async () => {
    await new BrowserContractServiceStorage(Network.SANDBOX).setContractAddress(NAME, ADDR_A)
    const fresh = new BrowserContractServiceStorage(Network.SANDBOX)
    expect((await fresh.getContractAddress(NAME))?.toString()).toBe(ADDR_A.toString())
  })

  it("round-trips artifact hashes and removeContract drops both maps", async () => {
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    await storage.setContractAddress(NAME, ADDR_A)
    await storage.setArtifactHashCache(NAME, "hash-1")
    expect((await storage.getArtifactHashCache()).get(NAME)).toBe("hash-1")
    await storage.removeContract(NAME)
    expect(await storage.getContractAddress(NAME)).toBeNull()
    expect((await storage.getArtifactHashCache()).get(NAME)).toBeUndefined()
  })

  it("round-trips the oxide tuple cache per network", async () => {
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    expect(await storage.getOxideTupleCache()).toBeNull()
    const cache = { fetchedAt: 123 } as unknown as CachedOxideTuple
    await storage.setOxideTupleCache(cache)
    expect(await storage.getOxideTupleCache()).toEqual(cache)
    storage.switchNetwork(Network.TESTNET)
    expect(await storage.getOxideTupleCache()).toBeNull()
  })

  it("fails soft on corrupt JSON", async () => {
    localStorage.setItem("obsidion_contracts_addresses", "{not json")
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    expect(await storage.getContractAddress(NAME)).toBeNull()
    await storage.setContractAddress(NAME, ADDR_A)
    expect((await storage.getContractAddress(NAME))?.toString()).toBe(ADDR_A.toString())
  })

  it("clear() wipes only the current network; clearAll() wipes everything", async () => {
    const storage = new BrowserContractServiceStorage(Network.SANDBOX)
    await storage.setContractAddress(NAME, ADDR_A)
    storage.switchNetwork(Network.TESTNET)
    await storage.setContractAddress(NAME, ADDR_B)
    await storage.clear()
    expect(await storage.getContractAddress(NAME)).toBeNull()
    storage.switchNetwork(Network.SANDBOX)
    expect((await storage.getContractAddress(NAME))?.toString()).toBe(ADDR_A.toString())
    await storage.clearAll()
    expect(await storage.getContractAddress(NAME)).toBeNull()
  })
})
