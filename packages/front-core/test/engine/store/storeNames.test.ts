import { describe, expect, it } from "vitest"
import { pxeStoreNames, walletDatabaseName } from "../../../src/engine/store/storeNames"

const ROLLUP = "0x" + "a".repeat(40)
const DIGEST = "0123456789abcdef0123456789abcdef"

describe("pxeStoreNames", () => {
  it("names the default node's store as it always has", () => {
    expect(pxeStoreNames(ROLLUP, undefined)).toEqual({
      dbName: `pxe_data_${ROLLUP}`,
      directory: `.aztec-kv-pxe-${ROLLUP}`,
    })
  })

  it("names a custom node's store with the digest of its endpoint", () => {
    expect(pxeStoreNames(ROLLUP, DIGEST)).toEqual({
      dbName: `pxe_data_${ROLLUP}_${DIGEST}`,
      directory: `.aztec-kv-pxe-${ROLLUP}_${DIGEST}`,
    })
  })
})

describe("walletDatabaseName", () => {
  it("names each rollup version's wallet database as it always has", () => {
    expect(walletDatabaseName("9")).toBe("wallet_9")
  })
})
