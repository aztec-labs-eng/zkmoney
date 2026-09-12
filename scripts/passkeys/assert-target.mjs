import { readFileSync } from "node:fs"

const [directory, environment, ...extra] = process.argv.slice(2)
if (!directory || !environment || extra.length) throw new Error("Usage: assert-target.mjs <dist> <environment>")

// Keep the deployment expectation independent of the app constants so a policy regression fails CI.
const expectedRpIds = new Map([
  ["production", "zk.money"],
  ["staging", "staging.zk.money"],
  ["preview", "staging.zk.money"],
  ["local", "localhost"],
])
const rpId = expectedRpIds.get(environment)
if (!rpId) throw new Error(`Unknown deployment environment: ${environment}`)
const target = JSON.parse(readFileSync(`${directory}/passkey-target.json`, "utf8"))
if (target?.rpId === "zk.money" && environment !== "production") {
  throw new Error(`The zk.money passkey RP may only ship in production builds, not ${environment}`)
}
if (target?.environment !== environment || target?.rpId !== rpId) {
  throw new Error(`Bundle targets ${JSON.stringify(target)}; expected ${environment} / ${rpId}`)
}
console.log(`Passkey target verified: ${environment} / ${rpId}`)
