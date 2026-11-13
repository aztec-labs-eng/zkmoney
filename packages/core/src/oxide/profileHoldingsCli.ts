import { Network } from "../constants/index.js"
import { pinnedOxideDeployment } from "./index.js"
import { profileHoldingsProblems } from "./profileHoldings.js"

// stdin: { manifest, portal, network } and the profile's keys; others are ignored. Prints each
// problem and fails when the pinned deployment cannot carry the profile's portals, holdings and
// investing assets, or a mainnet asset lacks terms.
try {
  process.stdin.setEncoding("utf8")
  let body = ""
  for await (const chunk of process.stdin) body += chunk
  const { manifest, portal, network, ...profile } = JSON.parse(body)
  const { deployment } = pinnedOxideDeployment(manifest, { portal })
  const problems = profileHoldingsProblems(deployment, profile, {
    mainnet: network === Network.MAINNET,
  })
  for (const problem of problems) process.stderr.write(`${problem}\n`)
  if (problems.length > 0) process.exitCode = 1
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
}
