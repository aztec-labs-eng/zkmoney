import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { checkMetricsArtifact } from "./build.mjs"

/** Stable tags select production; prerelease tags and manual builds select staging. */
export function desktopReleaseTarget(event, refType, refName) {
  if (
    event !== "workflow_dispatch" &&
    (event !== "push" || refType !== "tag" || !refName?.startsWith("desktop-v"))
  ) {
    throw new Error("Desktop releases require a desktop-v tag push or a manual build")
  }
  const production = event === "push" && !refName.slice("desktop-v".length).includes("-")
  return {
    environment: production ? "production" : "staging",
    slot: production ? "prod" : "staging",
    prerelease: !production,
  }
}

/** Bind the installer's proxy to the validated bundle and release slot. */
export function composeDesktopConfig(config, metricsFile, slot, hostname) {
  const environment = checkMetricsArtifact(metricsFile, slot)
  const target = JSON.parse(readFileSync(metricsFile, "utf8"))
  if (target.app !== "wallet" || target.analyticsUrl !== "/svc/usage") {
    throw new Error("Desktop bundles must use the same-origin /svc/usage endpoint")
  }
  const hosts =
    environment === "production"
      ? ["wallet.zk.money", "zk.money"]
      : ["wallet.staging.zk.money", "staging.zk.money"]
  if (!hosts.includes(hostname)) {
    throw new Error(
      `Desktop ${environment} metrics require a passkey hostname of ${hosts.join(
        " or ",
      )}; received ${hostname || "(empty)"}`,
    )
  }
  const upstream = `https://${hosts[0]}`
  return {
    ...config,
    hostname,
    localPort: 0,
    // Node resolves the hosted proxy independently of Chrome's loopback mapping.
    proxies: { "/svc/usage": `${upstream}/svc/usage` },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , configFile, metricsFile, slot, hostname] = process.argv
    if (configFile === "--release-target") {
      const target = desktopReleaseTarget(metricsFile, slot, hostname)
      for (const [key, value] of Object.entries(target)) console.log(`${key}=${value}`)
    } else {
      const config = composeDesktopConfig(
        JSON.parse(readFileSync(configFile, "utf8")),
        metricsFile,
        slot,
        hostname,
      )
      writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n")
      console.log(`Desktop metrics proxy: ${config.proxies["/svc/usage"]}`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
