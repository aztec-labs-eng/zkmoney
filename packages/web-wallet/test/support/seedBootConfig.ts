import { sandboxProfile, testnetProfile } from "../fixtures/sandboxProfile"

export const TEST_CONFIG = Symbol.for("zk.money/test-config")

export const sandboxBoot = () =>
  boot(sandboxProfile(), "http://localhost:8083/profiles/sandbox.json")

export const sandboxConfig = async () => (await sandboxBoot()).config

export const testnetConfig = async () =>
  (await boot(testnetProfile(), "https://cdn.zk.money/profiles/v5/current.json")).config

export const bridgeConfig = async (across: unknown) =>
  (await boot(testnetProfile(), "https://cdn.zk.money/profiles/v5/current.json", { across })).config

async function boot(
  profile: { profileId: string; network: string },
  profileUrl: string,
  features: Record<string, unknown> = {},
) {
  const document = {
    schemaVersion: "1",
    profileId: profile.profileId,
    network: profile.network,
    features,
  }
  const { resolveBootConfig } = await import("../../src/config/env")
  return resolveBootConfig({
    env: {
      VITE_NETWORK: profile.network,
      VITE_CONFIG_PROFILE_URL: profileUrl,
      VITE_CONFIG_EXPECTED_PROFILE_ID: profile.profileId,
    },
    fetchImpl: (async (input: RequestInfo | URL) =>
      new Response(JSON.stringify(String(input).includes("/features/") ? document : profile), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
  })
}
