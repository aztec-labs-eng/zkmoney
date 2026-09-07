import { readFileSync, writeFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { checkMetricsArtifact } from "./build.mjs"

/** Bind the installer's proxy to the validated bundle and release slot. */
export function composeDesktopConfig(config, metricsFile, slot, hostname) {
  const environment = checkMetricsArtifact(metricsFile, slot)
  const target = JSON.parse(readFileSync(metricsFile, "utf8"))
  if (target.app !== "wallet" || target.analyticsUrl !== "/svc/usage") {
    throw new Error("Desktop bundles must use the same-origin /svc/usage endpoint")
  }
  if (!hostname || !/^[a-z0-9.-]+$/i.test(hostname)) {
    throw new Error("Desktop builds require a valid passkey hostname")
  }
  const upstream =
    environment === "production" ? "https://wallet.zk.money" : "https://wallet.staging.zk.money"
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
    const config = composeDesktopConfig(
      JSON.parse(readFileSync(configFile, "utf8")),
      metricsFile,
      slot,
      hostname,
    )
    writeFileSync(configFile, JSON.stringify(config, null, 2) + "\n")
    console.log(`Desktop metrics proxy: ${config.proxies["/svc/usage"]}`)
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
