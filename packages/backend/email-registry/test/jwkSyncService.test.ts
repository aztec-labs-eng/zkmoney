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
import {
  APPLE_OIDC_ISSUER,
  GOOGLE_OIDC_ISSUER,
  PublicKeyRegistry,
  type PublicKey,
} from "@obsidion/sdk"
import { JWKSyncService } from "../src/services/JWKSyncService.js"
import type { OidcKeyRegistryServer } from "../src/services/OidcKeyRegistryServer.js"
import RegistryStore from "../src/registryStore.js"

const TEST_NETWORK_ID = "7".repeat(77)

function stubProviders(byIssuer: Record<string, string[]>) {
  vi.spyOn(PublicKeyRegistry.prototype, "getPublicKeysByIssuer").mockImplementation(
    async (issuer: string) =>
      (byIssuer[issuer] ?? []).map((jwk_id) => ({ jwk_id }) as unknown as PublicKey),
  )
}

async function dbIds(): Promise<bigint[]> {
  const result = await RegistryStore.getJwkIds(TEST_NETWORK_ID)
  if (result.isErr()) throw new Error(result.error.message)
  return result.value.map((k: { id: bigint }) => k.id)
}

describe("JWKSyncService change-gated sync", () => {
  const setIssuerJwks = vi.fn()
  const server = {
    networkId: TEST_NETWORK_ID,
    setIssuerJwks,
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
    setIssuerJwks.mockResolvedValue(undefined)
  })

  afterAll(async () => {
    if (dbAvailable) await teardownTestDatabase()
  })

  it("writes both issuers on first sync, then skips when unchanged", async () => {
    stubProviders({
      [GOOGLE_OIDC_ISSUER]: ["0x1", "0x2"],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })

    const first = await service.syncJwkKeys()
    expect(first.added).toEqual([1n, 2n, 3n])
    expect(setIssuerJwks).toHaveBeenCalledWith(GOOGLE_OIDC_ISSUER, [1n, 2n], undefined)
    expect(setIssuerJwks).toHaveBeenCalledWith(APPLE_OIDC_ISSUER, [3n], undefined)
    expect(await dbIds()).toEqual(expect.arrayContaining([1n, 2n, 3n]))

    const second = await service.syncJwkKeys()
    expect(second).toEqual({ added: [], removed: [] })
    expect(setIssuerJwks).toHaveBeenCalledTimes(2)
  })

  it("re-writes on rotation and updates the db mirror", async () => {
    stubProviders({
      [GOOGLE_OIDC_ISSUER]: ["0x1", "0x2"],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })
    await service.syncJwkKeys()

    stubProviders({
      [GOOGLE_OIDC_ISSUER]: ["0x9", "0x2"],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })
    const result = await service.syncJwkKeys()
    expect(result.added).toEqual([9n])
    expect(result.removed).toEqual([1n])
    expect(setIssuerJwks).toHaveBeenCalledWith(GOOGLE_OIDC_ISSUER, [9n, 2n], undefined)
    expect(setIssuerJwks).toHaveBeenCalledTimes(4)

    const ids = await dbIds()
    expect(ids).toEqual(expect.arrayContaining([9n, 2n, 3n]))
    expect(ids).not.toContain(1n)
  })

  it("refuses to sync when a provider returns an empty JWKS", async () => {
    stubProviders({
      [GOOGLE_OIDC_ISSUER]: ["0x1"],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })
    await service.syncJwkKeys()

    stubProviders({
      [GOOGLE_OIDC_ISSUER]: [],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })
    await expect(service.syncJwkKeys()).rejects.toThrow(/empty JWKS/)
    expect(setIssuerJwks).toHaveBeenCalledTimes(2)
    expect(await dbIds()).toContain(1n)
  })

  it("retries on the next run when the contract write fails (db not advanced)", async () => {
    stubProviders({
      [GOOGLE_OIDC_ISSUER]: ["0x1"],
      [APPLE_OIDC_ISSUER]: ["0x3"],
    })
    setIssuerJwks.mockRejectedValueOnce(new Error("tx failed"))
    await expect(service.syncJwkKeys()).rejects.toThrow("tx failed")
    expect(await dbIds()).toEqual([])

    const retry = await service.syncJwkKeys()
    expect(retry.added).toEqual([1n, 3n])
    expect(setIssuerJwks).toHaveBeenCalledWith(GOOGLE_OIDC_ISSUER, [1n], undefined)
  })
})
