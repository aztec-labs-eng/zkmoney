import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { COMPUTED_KEYS, LOCAL_NETWORK_DEFAULTS } from "../../scripts/dev-env/resume-node.mjs"

const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"))
const version =
  process.env.AZTEC_VERSION ?? pkg.dependencies["@aztec-labs/aztec.js"].replace(/^v/, "")
const source = readFileSync(
  join(
    homedir(),
    `.aztec/versions/${version}/node_modules/@aztec-labs/aztec/dest/local-network/local-network.js`,
  ),
  "utf8",
)

// The keys createLocalNetwork sets after spreading the env and its caller's config, each with the
// default it falls back to.
function upstreamDefaults() {
  const body = source.match(/const aztecNodeConfig = \{\n([\s\S]*?)\n {4}\};/)[1]
  const entries = {}
  for (const [, key, value] of body.matchAll(/^ {8}(\w+): ([^\n]*?),?$/gm)) {
    entries[key] = value.split(" ?? ").at(-1)
  }
  return entries
}

test("resume-node.mjs sets every config key createLocalNetwork sets", () => {
  assert.deepEqual(
    Object.keys(upstreamDefaults()).sort(),
    [...Object.keys(LOCAL_NETWORK_DEFAULTS), ...COMPUTED_KEYS].sort(),
  )
})

test("resume-node.mjs uses createLocalNetwork's defaults", () => {
  const upstream = upstreamDefaults()
  for (const [key, value] of Object.entries(LOCAL_NETWORK_DEFAULTS)) {
    assert.equal(upstream[key], String(value), key)
  }
})

test("createLocalNetwork still deploys L1 contracts on every start", () => {
  assert.match(source, /if \(!aztecNodeConfig\.p2pEnabled\) \{\n\s+await deployContractsToL1\(/)
})
