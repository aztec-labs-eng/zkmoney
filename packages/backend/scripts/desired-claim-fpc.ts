import { readFileSync } from "node:fs"
import { manageDesiredClaimFpc } from "../src/desiredClaimFpc.js"

try {
  const input = JSON.parse(readFileSync(process.argv[2], "utf8"))
  const result = await manageDesiredClaimFpc(
    {
      ...input,
      l1RpcUrl: process.env.DESIRED_L1_RPC_URL,
      nodeApiKey: process.env.DESIRED_AZTEC_API_KEY,
    },
    process.env.DESIRED_CLAIM_FPC_PASSWORD ?? "",
    process.env.DESIRED_OPERATOR_SECRET,
  )
  console.log(`DESIRED_CLAIM_FPC=${JSON.stringify(result)}`)
} catch {
  console.error(
    "The reviewed ClaimFPC operation failed. Inspect its instance and configuration before retrying.",
  )
  process.exitCode = 1
}
