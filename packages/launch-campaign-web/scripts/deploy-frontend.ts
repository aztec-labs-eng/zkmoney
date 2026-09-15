// Prebuilt Vercel deploy of the front end to one environment, the local equivalent of CI's
// deploy job (deploy-launch-campaign.yml): pull that environment's project env, build with it,
// upload the prebuilt output, and point the environment's domain at the deployment. The
// environment argument is validated before anything runs, so a missing argument fails instantly.
//   pnpm deploy:frontend <dev|staging|prod>
// dev deploys the Vercel preview environment and re-points launch.dev.zk.money; staging deploys
// the staging custom environment and re-points launch.staging.zk.money; prod deploys production
// (the production domain is assigned automatically).

import { execSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { parseEnv } from "node:util"
import { checkMetricsArtifact } from "../../../scripts/metrics/build.mjs"

const SLOTS = {
  dev: { slot: "preview", target: "", alias: "launch.dev.zk.money" },
  staging: { slot: "staging", target: " --target=staging", alias: "launch.staging.zk.money" },
  prod: { slot: "production", target: " --target=production", alias: null },
} as const

const [env] = process.argv.slice(2)
if (!env || !(env in SLOTS)) {
  console.error("Usage: pnpm deploy:frontend <dev|staging|prod>")
  process.exit(1)
}
const { slot, target, alias } = SLOTS[env as keyof typeof SLOTS]

execSync(`vercel pull --yes --environment=${slot}`, { stdio: "inherit" })
// Preserve local overrides while making the metrics target explicit for this build.
const overrideFile = ".env.production.local"
const previous = existsSync(overrideFile) ? readFileSync(overrideFile, "utf8") : undefined
try {
  writeFileSync(
    overrideFile,
    `${previous ?? ""}\nVITE_METRICS_ENVIRONMENT=${env === "prod" ? "production" : "staging"}\n`,
  )
  execSync(`vercel build${target}`, { stdio: "inherit" })
  checkMetricsArtifact(".vercel/output/static/metrics-target.json", slot)
} finally {
  if (previous === undefined) rmSync(overrideFile, { force: true })
  else writeFileSync(overrideFile, previous)
}

// `vercel deploy` recompiles vercel.ts against the bare process env (only `vercel build`
// composes the pulled project env), so inject the pulled file for the CAMPAIGN_API_ORIGIN
// guard in vercel.ts. Stdout is the deployment URL; progress streams on stderr.
const pulled = parseEnv(readFileSync(`.vercel/.env.${slot}.local`, "utf8")) as Record<string, string>
const url = execSync(`vercel deploy --prebuilt --yes${target}`, {
  stdio: ["inherit", "pipe", "inherit"],
  env: { ...process.env, ...pulled },
})
  .toString()
  .trim()
console.log(`deployed: ${url}`)

if (alias) execSync(`vercel alias set ${url} ${alias} --scope zkpassport`, { stdio: "inherit" })
