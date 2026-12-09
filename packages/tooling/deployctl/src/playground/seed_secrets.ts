import { createECDH, randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import type { ResolvedTarget } from "../target/resolve_target.ts"
import type { Parameters } from "./playground_common.ts"
import { aws, parameters, put, root, runPlaygroundCommand } from "./playground_common.ts"

interface Entry {
  path: string
  source: string
  playgroundSource?: string
  required: boolean
  tiers: string[]
  default?: string | Record<string, string>
}

function generate(source: string): string {
  switch (source) {
    case "generate:fr":
      return `0x00${randomBytes(31).toString("hex")}`
    case "generate:hex32":
      return randomBytes(32).toString("hex")
    case "generate:password31":
      return randomBytes(24).toString("base64url").slice(0, 31)
    default:
      throw new Error(`No playground generator for ${source}`)
  }
}

function seed(target: ResolvedTarget): void {
  const account = aws(target, "sts", "get-caller-identity", {}).Account
  if (account !== target.awsAccountId) throw new Error("AWS credentials belong to another account")
  const resolver = JSON.parse(process.env.TF_VAR_playground_resolver || "null")
  if (resolver !== null && (typeof resolver !== "object" || Array.isArray(resolver))) {
    throw new Error("TF_VAR_playground_resolver must be a JSON object or null")
  }
  const entries: Entry[] = JSON.parse(readFileSync(`${root}/iac/secrets/manifest.json`, "utf8")).entries
  const selected = entries.filter(
    (entry) =>
      (entry.tiers.includes("dev") || entry.tiers.includes("playground")) &&
      !/^(oidc-jwk-cron|zkmoney-api|oxide-periphery)\/|^web-wallet\/ZKMONEY_METRICS_KEY$/.test(entry.path),
  )
  const defaults = parameters(target, "/obsidion/plyg/defaults/")
  const current = parameters(target, `${target.ssmPrefix}/`)
  const resolverKeys = ["resolver-service/CIRCUIT_PRIVATE_KEY", "resolver-operator/OPERATOR_PRIVATE_KEY"]
  if (resolver !== null && current["facts/services/resolver-service/url"]) {
    for (const path of resolverKeys) {
      if (current[path] === undefined) throw new Error(`Restore the missing playground resolver key: ${path}`)
    }
  }
  const overrides = Object.fromEntries(
    Object.entries(current)
      .filter(([path]) => path.startsWith("overrides/"))
      .map(([path, value]) => [path.slice("overrides/".length), value]),
  )
  const known = new Set(selected.map((entry) => entry.path))
  for (const path of Object.keys(overrides)) {
    if (!known.has(path)) throw new Error(`Unknown playground override: ${path}`)
  }
  const values: Parameters = {}
  const generated: Parameters = {}
  const origins: Parameters = {}
  for (const entry of selected) {
    const { path } = entry
    const source = entry.playgroundSource ?? entry.source
    let fallback = typeof entry.default === "object" ? entry.default.dev : entry.default
    if (path === "common/AZTEC_NODE_URL" && target.generation !== "v5") fallback = undefined
    const shared = defaults[`${target.generation}/${path}`] ?? defaults[path]
    if (source.startsWith("generate:")) {
      generated[path] = current[`generated/${path}`] ?? current[path] ?? generate(source)
    }
    let value: string | undefined = overrides[path]
    let origin = "override"
    if (source.startsWith("mirror:")) {
      const mirrored = values[source.slice("mirror:".length)]
      if (value !== undefined && value !== mirrored) throw new Error(`Override differs from mirror source: ${path}`)
      value = mirrored
      origin = source
    } else if (value === undefined) {
      value = shared
      origin = "shared default"
      if (value === undefined && generated[path] !== undefined) {
        value = generated[path]
        origin = current[`generated/${path}`] === undefined && current[path] === undefined ? "generated" : "saved"
      }
      if (value === undefined) {
        if (path === "common/AZTEC_NODE_URL") value = target.nodeUrl
        if (path === "web-wallet/V5_ARCHIVE_NODE_URL") value = target.v5ArchiveNodeUrl
        origin = "target default"
      }
      if (value === undefined) {
        value = fallback
        origin = "manifest default"
      }
    }
    const nodeOverride = process.env.PLYG_NODE_OVERRIDE ?? process.env.NODE_URL
    if (path === "common/AZTEC_NODE_URL" && nodeOverride) {
      value = nodeOverride
      origin = "node override"
    }
    const archiveOverride = process.env.PLYG_ARCHIVE_NODE_OVERRIDE ?? process.env.V5_ARCHIVE_NODE_URL
    if (path === "web-wallet/V5_ARCHIVE_NODE_URL" && archiveOverride) {
      value = archiveOverride
      origin = "archive override"
    }
    if (value === "" || value === "REPLACE") throw new Error(`Empty or unseeded playground setting: ${path}`)
    if (value === undefined) {
      if (entry.required) throw new Error(`Missing playground default: ${path}`)
      continue
    }
    if (path === "web-wallet/PROXY_ROUTES") {
      let routes
      try {
        routes = JSON.parse(value)
      } catch {
        throw new Error("Invalid web-wallet/PROXY_ROUTES JSON")
      }
      delete routes.usage
      value = JSON.stringify(routes)
    }
    values[path] = value
    origins[path] = origin
  }
  for (const [path, value] of Object.entries(generated)) {
    if (current[`generated/${path}`] === undefined) put(target, `generated/${path}`, value, false)
  }
  for (const [path, value] of Object.entries(values)) {
    if (current[path] !== value) put(target, path, value)
    console.log(`${path}: ${origins[path]}`)
  }
  for (const entry of selected) {
    if (values[entry.path] === undefined && current[entry.path] !== undefined) {
      aws(target, "ssm", "delete-parameter", { Name: `${target.ssmPrefix}/${entry.path}` })
      console.log(`${entry.path}: removed absent optional setting`)
    }
  }
  if (resolver !== null) {
    // Neither key can come from a shared default or the normal override mechanism.
    for (const path of resolverKeys) {
      if (current[path] === undefined) {
        const key = createECDH("secp256k1")
        key.generateKeys()
        put(target, path, `0x${key.getPrivateKey().toString("hex").padStart(64, "0")}`, false)
      }
    }
  }
}

runPlaygroundCommand(process.argv[2], seed)
