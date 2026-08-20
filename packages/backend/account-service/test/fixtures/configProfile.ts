/**
 * A staging-shaped config profile: `versions` keyed x.y.z with `current` naming the live one,
 * `shared` = `{l1ChainId, xmtpEnv, rollupVersion}`, contract entries an L1/L2 union.
 *
 * `accountFactory` here is deliberately NOT the manifest's — the two really are different addresses
 * on staging, and the tests that matter most turn on which one gets picked.
 */

const L2 = (n: string) => `0x${n.repeat(64).slice(0, 64)}`

/** Ours, published by the deploy's envelope. Correct on mainnet only. */
export const PROFILE_ACCOUNT_FACTORY = "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001"

export function configProfile(
  overrides: {
    shared?: Record<string, unknown>
    version?: Record<string, unknown>
    top?: Record<string, unknown>
  } = {},
) {
  return {
    profileId: "staging-v5",
    network: "testnet",
    publishedAt: "2026-08-01T10:00:00.000Z",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
      rollupVersion: "4127419662",
      ...overrides.shared,
    },
    current: "0.0.2",
    versions: {
      "0.0.2": {
        schemaVersion: "1",
        deployedAt: "2026-08-01T09:00:00.000Z",
        nodeUrl: "https://node.staging.example",
        l1RpcUrl: "https://sepolia.staging.example/rpc",
        accountServiceUrl: "https://account.staging.example",
        zkmoneyApiUrl: "https://api.staging.example",
        paylinkDomain: "https://paylink.staging.example",
        oxide: {
          manifestUrl: "https://manifest.example/staging.json",
          stack: "v5",
          expectedGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
          // Matches the oxide manifest fixture's current.timestamp: a coherent pair is silent, so
          // the fetch-time advisory stays out of every unrelated test's stderr.
          expectedEntryTimestamp: "2026-08-01T10:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: PROFILE_ACCOUNT_FACTORY },
          oidcKeyRegistry: { address: L2("a"), classId: L2("b") },
        },
        ...overrides.version,
      },
    },
    ...overrides.top,
  }
}

/** Routes the profile URL and the manifest URL to different bodies. */
export function routedFetch(byUrl: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input)
    const match = Object.keys(byUrl).find((key) => url.includes(key))
    if (!match) return new Response("not found", { status: 404 })
    return new Response(JSON.stringify(byUrl[match]), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }) as unknown as typeof fetch
}
