/**
 * ohttp-canary: one run of the gateway's synthetic check, for a scheduled one-shot task. It reads
 * the tier's live profile, sends representative node, L1 and account-service reads through the
 * relay the profile's wallets use, prints one `ohttp.canary` line and exits non-zero on failure.
 * It holds no secret: the gateway injects every key.
 */

import { pathToFileURL } from "node:url"
import { fetchConfigProfile, resolveWalletProfileDocument } from "@obsidion/config-client"
import { canaryPlan, planFailure, runCanary, type CanaryReport } from "./src/canary.js"

async function report(env: NodeJS.ProcessEnv): Promise<CanaryReport> {
  const tier = env.OBSIDION_TIER
  let plan
  try {
    const profileUrl = required(env, "CANARY_PROFILE_URL")
    const resolved = resolveWalletProfileDocument(await fetchConfigProfile(profileUrl), {
      source: `profile at ${profileUrl}`,
      expectedProfileId: required(env, "CANARY_EXPECTED_PROFILE_ID"),
      network: required(env, "CANARY_NETWORK"),
    })
    plan = canaryPlan(resolved, {
      relay: env.CANARY_RELAY || undefined,
      nodeUrl: env.CANARY_NODE_URL || undefined,
      l1RpcUrl: env.CANARY_L1_RPC_URL || undefined,
    })
  } catch (error) {
    console.error("ohttp-canary: no plan:", error instanceof Error ? error.message : error)
    return planFailure(tier)
  }
  return runCanary(plan, { tier })
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name]
  if (!value) throw new Error(`${name} is unset`)
  return value
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void report(process.env).then((result) => {
    console.log(JSON.stringify(result))
    process.exit(result.ok ? 0 : 1)
  })
}
