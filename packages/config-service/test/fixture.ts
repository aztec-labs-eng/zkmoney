/**
 * A minimal valid profile, shaped like a real one but owned by this package. The documents the
 * host ships are its contract with publishing; this is the schema's contract with consumers, so
 * the two move independently.
 */
const F32 = (n: number) => "0x" + n.toString(16).padStart(64, "0")

export function stagingDoc(): any {
  return {
    schemaVersion: "1",
    profileId: "staging",
    network: "testnet",
    publishedAt: "2026-08-11T00:00:00.000Z",
    canonical: "v5",
    shared: {
      l1ChainId: 11155111,
      xmtpEnv: "dev",
    },
    versions: {
      v5: {
        gitSha: "a".repeat(40),
        rollupVersion: "1821665230",
        nodeUrl: "https://node.example",
        l1RpcUrl: "https://l1.example",
        accountServiceUrl: "https://account.example",
        zkmoneyApiUrl: "https://api.example",
        paylinkDomain: "https://paylink.example",
        oxide: {
          manifestUrl: "https://manifest.example/staging.json",
          stack: "v5",
          expectedGitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
        },
        contracts: {
          accountFactory: { address: "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001" },
          // A second L1 entry — L1 rows never reach a snapshot's L2 map.
          stealthPortal: { address: "0x11196a10ae4ceff9d44b40e254c039e6dd974111" },
          adminAccount: { address: F32(1), classId: F32(101) },
          alphaAccount: { address: F32(2), classId: F32(102) },
          oidcKeyRegistry: { address: F32(3), classId: F32(103) },
          sponsorFPC: { address: F32(4), classId: F32(104) },
          claimFpc: {
            address: F32(5),
            classId: F32(105),
            meta: { policyManifest: { root: F32(9), entries: [] } },
          },
          paylinkDirect: { classId: F32(106) },
        },
        vkeys: { zkJwtVkeyHash: F32(200) },
      },
      // A frozen version, predating claimFpc — key sets differ per version by design.
      v4: {
        gitSha: "b".repeat(40),
        rollupVersion: "1500000000",
        nodeUrl: "https://v4-node.example",
        l1RpcUrl: "https://v4-l1.example",
        accountServiceUrl: "https://v4-account.example",
        zkmoneyApiUrl: "https://v4-api.example",
        paylinkDomain: "https://v4-paylink.example",
        oxide: { manifestUrl: "https://manifest.example/staging.json", stack: "v4" },
        contracts: {
          accountFactory: { address: "0x64196a10ae4ceff9d44b40e254c039e6dd9740e9" },
          adminAccount: { address: F32(11), classId: F32(111) },
          alphaAccount: { address: F32(12), classId: F32(112) },
          oidcKeyRegistry: { address: F32(13), classId: F32(113) },
          sponsorFPC: { address: F32(14), classId: F32(114) },
        },
        vkeys: { zkJwtVkeyHash: F32(210) },
      },
    },
  }
}
