import { describe, expect, it } from "vitest"
import {
  ProfileNetworkMismatchError,
  WalletProfileError,
  resolveWalletProfile,
} from "../src/walletProfile.js"
import { stagingDoc } from "./fixture.js"

const PROFILE_URL = "https://config.example/profiles/staging.json"
const VKEY_HASH = "0x" + (200).toString(16).padStart(64, "0")

function fetchDoc(doc: unknown): typeof fetch {
  return async () =>
    new Response(JSON.stringify(doc), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
}

const refuseFetch: typeof fetch = async () => {
  throw new Error("fetch must not be called")
}

function input(overrides: Partial<Parameters<typeof resolveWalletProfile>[0]> = {}) {
  return {
    profileUrl: PROFILE_URL,
    expectedProfileId: "staging",
    network: "testnet",
    fetchImpl: fetchDoc(stagingDoc()),
    ...overrides,
  }
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise
  } catch (e) {
    return e
  }
  throw new Error("expected rejection")
}

describe("resolveWalletProfile", () => {
  it("resolves the canonical version into a snapshot", async () => {
    const boot = await resolveWalletProfile(input({ expectedZkJwtVkeyHash: VKEY_HASH }))

    expect(boot.versionId).toBe("v5")
    expect(boot.nodeUrl).toBe("https://node.example")
    expect(boot.profile.profileId).toBe("staging")
    expect(boot.snapshot.network).toBe("testnet")
    expect(boot.snapshot.contracts.oidcKeyRegistry?.address).toBe(
      boot.version.contracts.oidcKeyRegistry?.address,
    )
    expect(boot.snapshot.oxide?.manifestUrl).toBe("https://manifest.example/staging.json")
    expect(boot.zkJwtVkeySkew).toBe(false)
  })

  it("reports no skew when the version carries no vkeys", async () => {
    const doc = stagingDoc()
    doc.canonical = "v4"
    delete doc.versions.v4.vkeys

    const boot = await resolveWalletProfile(
      input({ fetchImpl: fetchDoc(doc), expectedZkJwtVkeyHash: VKEY_HASH }),
    )
    expect(boot.version.vkeys).toBeUndefined()
    expect(boot.zkJwtVkeySkew).toBe(false)
  })

  it("reports no skew when the caller bakes no hash", async () => {
    const boot = await resolveWalletProfile(input())
    expect(boot.zkJwtVkeySkew).toBe(false)
  })

  it("compares vkey hashes case-insensitively", async () => {
    const doc = stagingDoc()
    doc.versions.v5.vkeys.zkJwtVkeyHash = VKEY_HASH.toUpperCase().replace("0X", "0x")

    const boot = await resolveWalletProfile(
      input({ fetchImpl: fetchDoc(doc), expectedZkJwtVkeyHash: VKEY_HASH }),
    )
    expect(boot.zkJwtVkeySkew).toBe(false)
  })

  it("flags vkey skew without throwing", async () => {
    const boot = await resolveWalletProfile(
      input({ expectedZkJwtVkeyHash: "0x" + (201).toString(16).padStart(64, "0") }),
    )
    expect(boot.zkJwtVkeySkew).toBe(true)
  })

  it("refuses a canonical version compiled for another rollup", async () => {
    const error = await rejection(resolveWalletProfile(input({ expectedRollupVersion: "999" })))
    expect(error).toBeInstanceOf(WalletProfileError)
    expect((error as WalletProfileError).code).toBe("UNSUPPORTED_VERSION")
    expect((error as Error).message).toContain("An app update is required")
  })

  it("adopts the canonical version when the expected rollup matches", async () => {
    const boot = await resolveWalletProfile(input({ expectedRollupVersion: "1821665230" }))
    expect(boot.versionId).toBe("v5")
  })

  it("names both ids when the document is not the expected profile", async () => {
    const error = await rejection(resolveWalletProfile(input({ expectedProfileId: "mainnet" })))
    expect(error).toBeInstanceOf(WalletProfileError)
    expect((error as WalletProfileError).code).toBe("IDENTITY_MISMATCH")
    expect((error as Error).message).toContain("staging")
    expect((error as Error).message).toContain("mainnet")
  })

  it("raises a distinct, catchable type when the network differs", async () => {
    const error = await rejection(resolveWalletProfile(input({ network: "mainnet" })))
    expect(error).toBeInstanceOf(ProfileNetworkMismatchError)
    expect((error as ProfileNetworkMismatchError).profileNetwork).toBe("testnet")
    expect((error as ProfileNetworkMismatchError).activeNetwork).toBe("mainnet")
  })

  it("treats a wrong document as fatal even when its network also differs", async () => {
    const doc = stagingDoc()
    doc.profileId = "someone-elses"

    const error = await rejection(
      resolveWalletProfile(input({ fetchImpl: fetchDoc(doc), network: "mainnet" })),
    )
    expect(error).not.toBeInstanceOf(ProfileNetworkMismatchError)
    expect((error as WalletProfileError).code).toBe("IDENTITY_MISMATCH")
  })

  it("fails before fetching when either identity input is missing", async () => {
    for (const missing of [{ profileUrl: undefined }, { expectedProfileId: undefined }]) {
      const error = await rejection(
        resolveWalletProfile(input({ ...missing, fetchImpl: refuseFetch })),
      )
      expect(error).toBeInstanceOf(WalletProfileError)
      expect((error as WalletProfileError).code).toBe("MISSING_CONFIG")
    }
  })
})
