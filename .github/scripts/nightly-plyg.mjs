// Decides whether the nightly playground deploys, from Oxide's current v6-dev app entry and the
// profile the playground serves. Run by nightly-plyg.yml; see docs/named-deployments.md.
import { appendFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { postToCiChannel } from "./ci-linear.mjs"

const same = (a, b) =>
  typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase()
const short = (sha) => (sha ?? "none").slice(0, 10)

/**
 * The deploy decision. `profile` is the playground's served profile, or null before its first
 * deploy. A `manual` run deploys even when nothing changed.
 */
export function decide({ current, releases, profile, mainSha, manual }) {
  const dai = current.bridges?.find((bridge) => bridge.key === "dai")
  const oxide = {
    deploymentId: current.deploymentId,
    gitSha: current.gitSha,
    ensDomain: current.ensDomain,
    portal: dai?.portal,
  }
  const served = profile?.versions?.[profile.current]
  const oxideChanged =
    !same(served?.oxide?.portal, oxide.portal) || !same(served?.oxide?.expectedGitSha, oxide.gitSha)
  const base = { oxide, served: served ?? null, mainSha }

  const reason = manual
    ? "manual run"
    : oxideChanged
    ? `Oxide entry ${oxide.deploymentId} changed`
    : served?.gitSha !== mainSha
    ? "main changed"
    : null
  if (!reason) return { ...base, deploy: false, reason: "nothing to deploy", blocked: null }

  // The deploy refuses both of these; naming the Oxide-side cause here is clearer.
  const blocked = !dai
    ? `Oxide entry ${oxide.deploymentId} has no dai bridge`
    : !oxide.ensDomain
    ? `Oxide entry ${oxide.deploymentId} has no ensDomain (run ens_cutover)`
    : reusedClaimFpc(current, dai, releases)
  return { ...base, deploy: !blocked, reason, blocked: blocked || null }
}

/** ClaimFPC binds the account factory once, so a pin another factory already holds is unusable. */
function reusedClaimFpc(current, dai, releases) {
  const other = releases.deployments?.find(
    (entry) =>
      !same(entry.accountFactory, current.accountFactory) &&
      entry.bridges?.some((bridge) => same(bridge.fpcBeneficiary, dai.fpcBeneficiary)),
  )
  return other
    ? `Oxide entry ${current.deploymentId} reuses ClaimFPC ${dai.fpcBeneficiary} of ${other.deploymentId} (needs a new salt)`
    : ""
}

/** The run summary: what Oxide serves, what the playground serves, and the vendor pin drift. */
export function summary(decision, vendorPin) {
  const { oxide, served, mainSha } = decision
  const rows = [
    [
      "Oxide entry",
      `${oxide.deploymentId} @ ${short(oxide.gitSha)} (${oxide.ensDomain || "no ensDomain"})`,
    ],
    ["Oxide DAI Portal", oxide.portal ?? "none"],
    [
      "Served",
      served
        ? `${short(served.gitSha)} on Oxide ${short(served.oxide?.expectedGitSha)}`
        : "nothing",
    ],
    ["main", short(mainSha)],
    [
      "vendor/oxide",
      same(vendorPin, oxide.gitSha)
        ? short(vendorPin)
        : `${short(vendorPin)} (Oxide runs ${short(oxide.gitSha)})`,
    ],
    [
      "Decision",
      decision.blocked ?? (decision.deploy ? `deploy: ${decision.reason}` : decision.reason),
    ],
  ]
  return [
    "### Nightly playground",
    "",
    "| | |",
    "|---|---|",
    ...rows.map(([k, v]) => `| ${k} | ${v} |`),
    "",
  ].join("\n")
}

async function getJson(url, { optional = false } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) })
  if (optional && (response.status === 403 || response.status === 404)) return null
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response.json()
}

async function main(env) {
  const command = process.argv[2]
  if (command === "notify") {
    const text = `:warning: Nightly playground: ${env.FAILURE}. ${env.RUN_URL}`
    if (!env.SLACK_BOT_TOKEN) return console.log(`slack (no token): ${text}`)
    return postToCiChannel(env, text)
  }
  if (command !== "decide") throw new Error("usage: nightly-plyg.mjs decide|notify")

  const [current, releases, profile] = await Promise.all([
    getJson(`${env.OXIDE_APPS}/current.json`),
    getJson(env.OXIDE_MANIFEST_URL),
    getJson(env.PROFILE_URL, { optional: true }),
  ])
  const decision = decide({
    current,
    releases,
    profile,
    mainSha: env.MAIN_SHA,
    manual: env.MANUAL === "true",
  })
  appendFileSync(env.GITHUB_STEP_SUMMARY, summary(decision, env.VENDOR_PIN))
  const outputs = {
    deploy: String(decision.deploy),
    portal: decision.oxide.portal ?? "",
    blocked: decision.blocked ?? "",
    reason: decision.reason,
    inputs: `Oxide ${decision.oxide.deploymentId} @ ${short(decision.oxide.gitSha)}, main ${short(
      env.MAIN_SHA,
    )}`,
  }
  appendFileSync(
    env.GITHUB_OUTPUT,
    Object.entries(outputs)
      .map(([k, v]) => `${k}=${v}\n`)
      .join(""),
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.env).catch((error) => {
    console.error(`nightly-plyg: ${error.message}`)
    process.exitCode = 1
  })
}
