/**
 * Boot config for component tests.
 *
 * `getConfig()` throws until a profile has resolved, so any test that mounts a component reaching
 * for config has to boot one first — the app does it once in `main.tsx` before it renders anything.
 */
import { ZKJWT_VKEY_HASH } from "@obsidion/core/constants"

const PROFILE_URL = "http://localhost:8083/profiles/sandbox.json"
const F32 = (n: number) => "0x" + n.toString(16).padStart(64, "0")

function sandboxProfile() {
  return {
    profileId: "sandbox",
    network: "sandbox",
    publishedAt: "2026-08-12T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    shared: { l1ChainId: 31337, xmtpEnv: "local", rollupVersion: "1821665230" },
    current: "0.0.1",
    versions: {
      "0.0.1": {
        schemaVersion: "1",
        deployedAt: "2026-08-12T00:00:00.000Z",
        nodeUrl: "http://profile-node.test",
        l1RpcUrl: "http://profile-l1.test",
        accountServiceUrl: "http://profile-account.test",
        zkmoneyApiUrl: "http://profile-analytics.test",
        paylinkDomain: "http://profile-paylink.test",
        oxide: {
          manifestUrl: "http://profile-oxide.test/sandbox.v4.json",
          portal: "0x92308cE04e2416f20b03e941a14F9238C3603334",
          expectedEntryTimestamp: "2026-08-01T09:00:00.000Z",
        },
        contracts: {
          accountFactory: { address: "0x2c5eabc1c0ff859900efbe47a55e8f171d6ac001" },
          obsidionAccountAlpha: { classId: F32(102) },
          paylinkDirect: { classId: F32(106) },
        },
        vkeys: { zkJwtVkeyHash: ZKJWT_VKEY_HASH },
      },
    },
  }
}

/** Resolve the boot config from an in-process profile. Safe to call more than once. */
export async function seedBootConfig(): Promise<void> {
  const { resolveBootConfig } = await import("../src/config/env")
  await resolveBootConfig({
    env: {
      VITE_CONFIG_PROFILE_URL: PROFILE_URL,
      VITE_CONFIG_EXPECTED_PROFILE_ID: "sandbox",
    },
    fetchImpl: (async () =>
      new Response(JSON.stringify(sandboxProfile()), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
  })
}
