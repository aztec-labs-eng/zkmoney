import { readFileSync } from "node:fs"
import { assertProfileCompatibility, withoutUrlCredentials } from "../src/profileCompatibility.js"

const [profilePath, profileId, network, check] = process.argv.slice(2)
const nodeApiKey = process.env.AZTEC_NODE_API_KEY || undefined
try {
  if (!profilePath || !profileId || !network || (check !== "prepare" && check !== "runtime"))
    throw new Error(
      "usage: profile-compatibility.ts <profile.json> <profileId> <network> <prepare|runtime>",
    )
  const result = await assertProfileCompatibility({
    profile: JSON.parse(readFileSync(profilePath, "utf8")),
    profileId,
    network,
    check,
    nodeApiKey,
  })
  console.log(`PROFILE_COMPATIBILITY=${JSON.stringify(result)}`)
} catch (error) {
  let message = withoutUrlCredentials(
    error instanceof Error ? error.message : "Unknown compatibility failure",
  )
  if (nodeApiKey)
    message = message
      .replaceAll(nodeApiKey, "[redacted]")
      .replaceAll(encodeURIComponent(nodeApiKey), "[redacted]")
  console.error(`Profile compatibility failed: ${message}`)
  process.exitCode = 1
}
