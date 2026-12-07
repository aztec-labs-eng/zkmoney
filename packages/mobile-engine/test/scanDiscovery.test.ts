// What a deposit pass waits for before it reads the account's events on each table row's token.
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { fixed, type SipaDiscovery } from "@obsidion/front-core/headless"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { scanDiscovery } from "../src/app/scanDiscovery"

// Mainnet's table rows: Main's token and the two Savings share tokens.
const OXDAI = "0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3"
const OXSTEAKUSDC = "0x0860d00c9f0c9c2dbf4003c0c19dc0a3b372dd92234c0ec8c320de659bc03775"
const OXSUSDS = "0x2905e147613fbf166db8a599524724b1fedce4d97caaf55a9d9b174ba2dc18ac"
const FOUND = { broadcaster: {} } as SipaDiscovery

/**
 * A PXE that holds each token's immutables once stored, under a table with `rows`. A store waits
 * for `held`, and `failOnce`'s first store fails.
 */
function pxe({
  held,
  failOnce,
  rows = [OXDAI, OXSTEAKUSDC, OXSUSDS],
}: { held?: Promise<void>; failOnce?: string; rows?: string[] } = {}) {
  const stored = new Set<string>()
  let failed = false
  const wallet = {
    async ensureTokenImmutablesStored(_contracts: ContractService, token: AztecAddress) {
      await held
      const key = token.toString()
      if (key === failOnce && !failed) {
        failed = true
        throw new Error(`the immutables of ${key} could not be read`)
      }
      stored.add(key)
    },
  }
  const discovery = scanDiscovery({
    wallet: fixed("wallet", wallet as unknown as ObsidionWallet),
    contractService: fixed("contractService", {} as ContractService),
    rows: async () => rows.map((l2Token) => ({ l2Token })),
    discovery: () => fixed("sipaDiscovery", FOUND),
  })
  return { stored, discovery }
}

describe("scanDiscovery", () => {
  it("is ready only once every row's token holds its immutables", async () => {
    let release = () => {}
    const { stored, discovery } = pxe({ held: new Promise((resolve) => (release = resolve)) })
    let ready = false
    const found = discovery()
      .ready()
      .then((value) => ((ready = true), value))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ready).toBe(false)
    release()
    await expect(found).resolves.toBe(FOUND)
    expect([...stored].sort()).toEqual([OXDAI, OXSTEAKUSDC, OXSUSDS].sort())
  })

  it("stores a token whose store failed again when the next pass asks", async () => {
    const { stored, discovery } = pxe({ failOnce: OXSUSDS })
    await expect(discovery().ready()).rejects.toThrow(OXSUSDS)
    await expect(discovery().ready()).resolves.toBe(FOUND)
    expect(stored.has(OXSUSDS)).toBe(true)
  })

  it("stores the token of a row the table gains after a pass", async () => {
    const rows = [OXDAI, OXSTEAKUSDC]
    const { stored, discovery } = pxe({ rows })
    await discovery().ready()
    rows.push(OXSUSDS)
    await expect(discovery().ready()).resolves.toBe(FOUND)
    expect(stored.has(OXSUSDS)).toBe(true)
  })
})
