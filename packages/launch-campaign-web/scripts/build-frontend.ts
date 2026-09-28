// Build the front end the way CI does for an environment: export that GitHub environment's VITE_
// variables, select metrics for the target environment, and run `pnpm build`.
// Reads them with the gh CLI, so it needs a login with access to the repository's environments.
//   pnpm build:frontend <dev|staging|prod>        # then pnpm publish:frontend <env>

import { execFileSync, execSync } from "node:child_process"
import { githubEnvironment } from "./aws-profile"

const [env] = process.argv.slice(2)
if (!env || !["dev", "staging", "prod"].includes(env)) {
  console.error("Usage: pnpm build:frontend <dev|staging|prod>")
  process.exit(1)
}
const environment = githubEnvironment(env)
const listed = JSON.parse(
  execFileSync("gh", ["variable", "list", "--env", environment, "--json", "name,value"], {
    encoding: "utf8",
  }),
) as { name: string; value: string }[]
const vite = Object.fromEntries(
  listed.filter((v) => v.name.startsWith("VITE_") && v.name !== "VITE_PASSKEY_RP_ID").map((v) => [v.name, v.value]),
)
if (Object.keys(vite).length === 0) {
  console.error(`${environment} has no VITE_ variables; nothing to build for`)
  process.exit(1)
}
console.log(`${environment}: ${Object.keys(vite).sort().join(", ")}`)
execSync("pnpm build", {
  stdio: "inherit",
  env: {
    ...process.env,
    ...vite,
    VITE_PASSKEY_ENVIRONMENT: env === "prod" ? "production" : "staging",
    VITE_METRICS_ENVIRONMENT: env === "prod" ? "production" : "staging",
  },
})
execSync("pnpm assert:eligibility-artifact", { stdio: "inherit" })
