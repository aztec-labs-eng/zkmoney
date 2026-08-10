"use strict"

const fs = require("node:fs")
const path = require("node:path")

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"))
}

function normalizeStartPath(value) {
  if (typeof value !== "string" || value.length === 0) {
    return "/"
  }
  return value.startsWith("/") ? value : `/${value}`
}

// "localhost" selects the sandbox dev mode: no host-resolver mapping, Chrome opens
// https://localhost:<port> directly (already a valid passkey RP).
function validateHostname(hostname) {
  if (typeof hostname === "string" && hostname.toLowerCase() === "localhost") {
    return "localhost"
  }
  if (
    typeof hostname !== "string" ||
    hostname.length === 0 ||
    hostname.length > 253 ||
    !/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]{2,63}$/.test(
      hostname,
    )
  ) {
    throw new Error(`Invalid hostname: ${String(hostname)}`)
  }
  return hostname.toLowerCase()
}

function validateProxies(proxies) {
  if (proxies === undefined || proxies === null) {
    return {}
  }
  if (typeof proxies !== "object" || Array.isArray(proxies)) {
    throw new Error("proxies must be an object mapping path prefixes to target origins")
  }
  for (const [prefix, target] of Object.entries(proxies)) {
    if (!prefix.startsWith("/") || (prefix.endsWith("/") && prefix !== "/")) {
      throw new Error(`Proxy prefix must start with "/" and not end with "/": ${prefix}`)
    }
    let url
    try {
      url = new URL(target)
    } catch {
      throw new Error(`Proxy target for ${prefix} is not a valid URL: ${String(target)}`)
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error(`Proxy target for ${prefix} must be http(s): ${String(target)}`)
    }
  }
  return proxies
}

function loadConfig(resourceRoot) {
  const defaultsPath = path.join(resourceRoot, "config", "default.json")
  const config = readJson(defaultsPath)

  if (process.env.OBSIDION_LOCAL_HOSTNAME) {
    config.hostname = process.env.OBSIDION_LOCAL_HOSTNAME
  }
  if (process.env.OBSIDION_LOCAL_START_PATH) {
    config.startPath = process.env.OBSIDION_LOCAL_START_PATH
  }
  if (process.env.OBSIDION_LOCAL_TEST_TYPE === "0") {
    config.includeTestTypeFlag = false
  }
  if (process.env.OBSIDION_ENCLAVE_TARGET) {
    config.proxies = { ...config.proxies, "/svc/enclave": process.env.OBSIDION_ENCLAVE_TARGET }
  }

  config.hostname = validateHostname(config.hostname)
  config.startPath = normalizeStartPath(config.startPath)
  config.certificateDays = Number(config.certificateDays || 3650)
  // With a localhost hostname the port is part of the origin (and of the storage
  // partition), so it must be stable across launches; mapped hostnames sit behind
  // :443 and can take any free port. 0 = ephemeral.
  config.localPort = Number(config.localPort || 0)
  if (!Number.isInteger(config.localPort) || config.localPort < 0 || config.localPort > 65535) {
    throw new Error("localPort must be an integer in [0, 65535]")
  }
  config.spaFallback = config.spaFallback !== false
  config.proxies = validateProxies(config.proxies)

  if (config.contentSecurityPolicy !== null && config.contentSecurityPolicy !== undefined) {
    if (
      typeof config.contentSecurityPolicy !== "string" ||
      config.contentSecurityPolicy.length === 0
    ) {
      throw new Error("contentSecurityPolicy must be null or a non-empty string")
    }
  } else {
    config.contentSecurityPolicy = null
  }

  if (!Number.isInteger(config.certificateDays) || config.certificateDays < 1) {
    throw new Error("certificateDays must be a positive integer")
  }

  return Object.freeze(config)
}

module.exports = {
  loadConfig,
  normalizeStartPath,
  validateHostname,
  validateProxies,
}
