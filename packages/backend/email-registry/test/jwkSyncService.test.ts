import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest"
import {
  setupTestDatabase,
  cleanDatabase,
  teardownTestDatabase,
  isDatabaseAvailable,
} from "./setup/db.js"

// Keep the aztec.js module graph out of the suite (OidcKeyRegistryServer imports BatchCall).
vi.mock("@aztec/aztec.js/contracts", () => ({ BatchCall: class {} }))

// Resolves to test/stubs/obsidionSdk.ts via the vitest.config alias.
import { PublicKeyRegistry, type PublicKey } from "@obsidion/sdk"
import { JWKSyncService } from "../src/services/JWKSyncService.js"
import {
  GOOGLE_OIDC_ISSUER,
  type OidcKeyRegistryServer,
} from "../src/services/OidcKeyRegistryServer.js"
import RegistryStore from "../src/registryStore.js"

const TEST_NETWORK_ID = "7".repeat(77)

function stubProviders(google: string[], apple: string[]) {
  vi.spyOn(PublicKeyRegistry.prototype, "getPublicKeysByIssuer").mockImplementation(
    async (issuer: string) =>
      (issuer === GOOGLE_OIDC_ISSUER ? google : apple).map(
        (jwk_id) => ({ jwk_id }) as unknown as PublicKey,
      ),
  )
}

async function dbIds(): Promise<bigint[]> {
  const result = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
  if (result.isErr()) throw new Error(result.error.message)
  return result.value.map((k: { id: bigint }) => k.id)
}

describe("JWKSyncService change-gated sync", () => {
  const setGoogleJwks = vi.fn()
  const setAppleJwks = vi.fn()
  const server = {
    networkId: TEST_NETWORK_ID,
    setGoogleJwks,
    setAppleJwks,
  } as unknown as OidcKeyRegistryServer
  const service = new JWKSyncService(server)

  let dbAvailable = false

  beforeAll(async () => {
    dbAvailable = await isDatabaseAvailable()
    if (dbAvailable) {
      await setupTestDatabase()
    } else {
      console.error("Database not available")
    }
  })

  beforeEach(async () => {
    if (dbAvailable) await cleanDatabase()
    vi.clearAllMocks()
    setGoogleJwks.mockResolvedValue(undefined)
    setAppleJwks.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    if (dbAvailable) await teardownTestDatabase()
  })

  it("writes both issuers on first sync, then skips when unchanged", async () => {
    stubProviders(["0x1", "0x2"], ["0x3"])

    const first = await service.syncJwkKeys()
    expect(first.added).toEqual([1n, 2n, 3n])
    expect(setGoogleJwks).toHaveBeenCalledWith([1n, 2n], undefined)
    expect(setAppleJwks).toHaveBeenCalledWith([3n], undefined)
    expect(await dbIds()).toEqual(expect.arrayContaining([1n, 2n, 3n]))

    const second = await service.syncJwkKeys()
    expect(second).toEqual({ added: [], removed: [] })
    expect(setGoogleJwks).toHaveBeenCalledTimes(1)
    expect(setAppleJwks).toHaveBeenCalledTimes(1)
  })

  it("re-writes on rotation and updates the db mirror", async () => {
    stubProviders(["0x1", "0x2"], ["0x3"])
    await service.syncJwkKeys()

    stubProviders(["0x9", "0x2"], ["0x3"])
    const result = await service.syncJwkKeys()
    expect(result.added).toEqual([9n])
    expect(result.removed).toEqual([1n])
    expect(setGoogleJwks).toHaveBeenLastCalledWith([9n, 2n], undefined)
    expect(setAppleJwks).toHaveBeenCalledTimes(2)

    const ids = await dbIds()
    expect(ids).toEqual(expect.arrayContaining([9n, 2n, 3n]))
    expect(ids).not.toContain(1n)
  })

  it("refuses to sync when a provider returns an empty JWKS", async () => {
    stubProviders(["0x1"], ["0x3"])
    await service.syncJwkKeys()

    stubProviders([], ["0x3"])
    await expect(service.syncJwkKeys()).rejects.toThrow(/empty JWKS/)
    expect(setGoogleJwks).toHaveBeenCalledTimes(1)
    expect(await dbIds()).toContain(1n)
  })

  it("retries on the next run when the contract write fails (db not advanced)", async () => {
    stubProviders(["0x1"], ["0x3"])
    setGoogleJwks.mockRejectedValueOnce(new Error("tx failed"))
    await expect(service.syncJwkKeys()).rejects.toThrow("tx failed")
    expect(await dbIds()).toEqual([])

    const retry = await service.syncJwkKeys()
    expect(retry.added).toEqual([1n, 3n])
    expect(setGoogleJwks).toHaveBeenLastCalledWith([1n], undefined)
  })
})
