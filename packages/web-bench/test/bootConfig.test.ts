import { describe, expect, it } from "vitest"
import { DEFAULT_PROFILE_URL, resolveBenchConfig } from "../src/bootConfig"

const L2 = (n: string) => `0x${n.repeat(64).slice(0, 64)}`

function sandboxProfile(overrides: Record<string, unknown> = {}): any {
  return {
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-01T10:00:00.000Z",
    shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1" },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-01T10:00:00.000Z",
        // Deliberately NOT the @obsidion/core default, so a probe still pointed at the hardcoded
        // URL fails this fixture rather than passing by coincidence.
        nodeUrl: "http://localhost:9999",
        l1RpcUrl: "http://localhost:8545",
        accountServiceUrl: "http://localhost:5060",
        zkmoneyApiUrl: "http://localhost:5070",
        paylinkDomain: "http://localhost:3000",
        oxide: {
          manifestUrl: "http://localhost:8083/oxide/sandbox.v4.json",
          portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: `0x${"a".repeat(40)}` },
          sponsorFPC: { classId: L2("b") },
        },
      },
    },
    ...overrides,
  }
}

const serving = (body: unknown): typeof fetch =>
  (async () =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch

describe("resolveBenchConfig", () => {
  it("takes the node URL from the profile's live version", async () => {
    const boot = await resolveBenchConfig(DEFAULT_PROFILE_URL, serving(sandboxProfile()))

    expect(boot.nodeUrl).toBe("http://localhost:9999")
    expect(boot.snapshot).toBeDefined()
  })

  it("refuses a non-sandbox profile", async () => {
    // The default profile URL is a real URL, so a pasted staging one resolves. This assertion, not
    // the default, is what stops a benchmarking tool acting on a deployed tier.
    // https throughout: the schema requires it off sandbox, so an http fixture would be rejected
    // during parse and never reach the guard this asserts.
    const staging = sandboxProfile({
      profileId: "staging",
      network: "testnet",
      shared: { l1ChainId: 11155111, xmtpEnv: "dev", rollupVersion: "1" },
      versions: {
        "0.0.1": {
          ...sandboxProfile().versions["0.0.1"],
          nodeUrl: "https://node.staging.example",
          l1RpcUrl: "https://rpc.staging.example",
          accountServiceUrl: "https://account.staging.example",
          zkmoneyApiUrl: "https://api.staging.example",
          paylinkDomain: "https://paylink.staging.example",
          oxide: {
            manifestUrl: "https://manifest.staging.example/x.json",
            portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
            expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
          },
        },
      },
    })

    await expect(resolveBenchConfig(DEFAULT_PROFILE_URL, serving(staging))).rejects.toThrow(
      /sandbox-only/,
    )
  })

  it("surfaces an unreachable profile rather than falling back to localhost:8080", async () => {
    const missing = (async () => new Response("nope", { status: 404 })) as unknown as typeof fetch

    await expect(resolveBenchConfig(DEFAULT_PROFILE_URL, missing)).rejects.toThrow()
  })

  it("pins a version for both the node URL and the snapshot, while current points elsewhere", async () => {
    // Loosely typed: the fixture literal's type carries only "0.0.1", and this test appends.
    const doc = sandboxProfile() as Record<string, any>
    doc.versions["0.0.2"] = {
      ...doc.versions["0.0.1"],
      nodeUrl: "http://localhost:7777",
      contracts: {
        ...doc.versions["0.0.1"].contracts,
        sponsorFPC: { classId: L2("d") },
      },
    }
    doc.current = "0.0.2"

    const boot = await resolveBenchConfig(DEFAULT_PROFILE_URL, serving(doc), "0.0.1")
    expect(boot.nodeUrl).toBe("http://localhost:9999")
    expect(boot.snapshot.contracts.sponsorFPC?.classId).toBe(L2("b"))
  })
})
