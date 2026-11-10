import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import type { Address } from "viem"
import { readForkSky, skyVariables, wardDevAccounts } from "../scripts/lib/sandboxFork.js"

/** Oxide's mainnet Sky seeds, at its pin. */
const seed = (path: string) =>
  JSON.parse(
    readFileSync(
      fileURLToPath(
        new URL(
          `../../../../vendor/oxide/environments/deployments/seeds/v6-prod/${path}`,
          import.meta.url,
        ),
      ),
      "utf8",
    ),
  )

/** An L1 with code at the addresses `has` picks. */
const l1 = (has: (address: Address) => boolean) => ({
  getCode: async ({ address }: { address: Address }) =>
    has(address) ? ("0x60" as const) : undefined,
})

describe("readForkSky", () => {
  it("leaves an L1 without mainnet's Sky on the mocks", async () => {
    expect(await readForkSky(l1(() => false))).toBeUndefined()
  })

  it("takes the contracts oxide's mainnet Sky feature binds, under oxide's variable names", async () => {
    const sky = await readForkSky(l1(() => true))
    const { variables } = seed("features/fea-sky-v6.json")
    expect(skyVariables(sky!)).toEqual({
      skyDaiAddress: variables.skyDaiAddress,
      skyUsdsAddress: variables.skyUsdsAddress,
      skyDaiUsdsAddress: variables.skyDaiUsdsAddress,
    })
    expect(sky!.sUsds.toLowerCase()).toBe(
      seed("bridges/brg-susds-v6.json").deployment.underlyingAddress,
    )
  })

  it("refuses a fork from before Sky launched", async () => {
    const dai = (await readForkSky(l1(() => true)))!.dai
    await expect(readForkSky(l1((address) => address === dai))).rejects.toThrow(/sUsds/)
  })
})

describe("wardDevAccounts", () => {
  it("sets each token's ward for the ten dev accounts, at the slot Solidity gives `wards`", async () => {
    const storage = new Map<string, unknown>()
    const client = {
      request: async ({ params: [token, slot, value] }: { params: unknown[] }) =>
        storage.set(`${token}:${slot}`, value),
    }
    await wardDevAccounts(client, ["0xdai", "0xusds"] as Address[])

    // `cast index address <dev account> 0` for the first and the last dev account.
    const first = "0x723077b8a1b173adc35e5f0e7e3662fd1208212cb629f9c128551ea7168da722"
    const last = "0xa1d47ef1a6916dfbe65888f77739da164feb3a9a6afc95ee57e8b3e85ea5e955"
    const one = `0x${"0".repeat(63)}1`
    expect(storage.size).toBe(20)
    for (const token of ["0xdai", "0xusds"]) {
      expect(storage.get(`${token}:${first}`)).toBe(one)
      expect(storage.get(`${token}:${last}`)).toBe(one)
    }
  })
})
