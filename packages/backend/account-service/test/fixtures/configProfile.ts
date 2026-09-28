const L2 = (n: string) => `0x${n.repeat(64).slice(0, 64)}`

export const PAYLINK_DIRECT_CLASS_ID = L2("d")
export const PAYLINK_EMAIL_CLASS_ID = L2("e")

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
          manifestUrl: "https://manifest.example/staging.v4.json",
          portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
          expectedGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
          // Matches the oxide manifest fixture's updatedAt: a coherent pair is silent, so the
          // fetch-time advisory stays out of every unrelated test's stderr.
        },
        contracts: {
          oidcKeyRegistry: { address: L2("a"), classId: L2("b") },
          paylinkDirect: { classId: PAYLINK_DIRECT_CLASS_ID },
          paylinkEmail: { classId: PAYLINK_EMAIL_CLASS_ID },
        },
        ...overrides.version,
      },
    },
    ...overrides.top,
  }
}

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
