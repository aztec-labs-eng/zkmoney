/**
 * Boot config for component tests.
 *
 * `getConfig()` throws until a profile has resolved, so any test that mounts a component reaching
 * for config has to boot one first — the app does it once in `main.tsx` before it renders anything.
 */
import { sandboxProfile } from "../fixtures/sandboxProfile"

/** Resolve the boot config from an in-process profile, `env` over its own. Safe to call again. */
export const seedBootConfigWith = async (env: Record<string, string>) =>
  void (await seed(sandboxProfile(), "http://localhost:8083/profiles/sandbox.json", env))
export const seedBootConfig = () => seedBootConfigWith({})

/** The boot the sandbox profile resolves to. */
export const sandboxBoot = () =>
  seed(sandboxProfile(), "http://localhost:8083/profiles/sandbox.json")

/** The sandbox profile's config, as a page booted on it holds it, `env` over its own. */
export const sandboxConfig = async (env: Record<string, string> = {}) =>
  (await seed(sandboxProfile(), "http://localhost:8083/profiles/sandbox.json", env)).config

/** The testnet profile's config: its L1 has a public explorer. */
export const testnetConfig = async () =>
  (await seed(testnetProfile(), "https://cdn.zk.money/profiles/v5/current.json")).config

async function seed(
  profile: { profileId: string; network: string },
  profileUrl: string,
  env: Record<string, string> = {},
) {
  const { resolveBootConfig } = await import("../../src/config/env")
  return resolveBootConfig({
    env: {
      VITE_NETWORK: profile.network,
      VITE_CONFIG_PROFILE_URL: profileUrl,
      VITE_CONFIG_EXPECTED_PROFILE_ID: profile.profileId,
      ...env,
    },
    fetchImpl: (async () =>
      new Response(JSON.stringify(profile), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch,
  })
}
