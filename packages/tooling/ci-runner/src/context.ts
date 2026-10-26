import { createHash } from "node:crypto"
import type { Context } from "./types.ts"

export function cacheContext(env: NodeJS.ProcessEnv): Context | undefined {
  if (!env.CI_CACHE_CONTEXT?.trim()) return undefined
  const declared = new Set((env.CI_CACHE_ENV_KEYS ?? "").split(",").filter(Boolean))
  const inputs = Object.entries(env)
    .filter(
      ([key]) =>
        declared.has(key) ||
        /^(VITE_|PXE_|OXIDE_|AZTEC_|NOIR_|NARGO_|BB_|TEST_|E2E_|VITEST_|PLAYWRIGHT_)/.test(key) ||
        /^(NODE_ENV|NODE_OPTIONS|TZ|LANG|LC_ALL)$/.test(key),
    )
    .sort(([a], [b]) => a.localeCompare(b))
  return {
    runtime: env.CI_CACHE_CONTEXT,
    environment: createHash("sha256").update(JSON.stringify(inputs)).digest("hex"),
    mutableProfile: Boolean(env.VITE_CONFIG_PROFILE_URL),
  }
}
