import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const script = fileURLToPath(new URL("../../scripts/dev-env/sandbox-publisher.sh", import.meta.url))
const mnemonic = "test test test test test test test test test test test junk"
const derive = (index) =>
  execFileSync("cast", ["wallet", "private-key", mnemonic, String(index)], {
    encoding: "utf8",
  }).trim()
const address = (key) =>
  execFileSync("cast", ["wallet", "address", "--private-key", key], {
    encoding: "utf8",
  }).trim()
const configuredAddress = (value, legacyValue = "") =>
  execFileSync("bash", [
    "-ec",
    'source "$1"; cast wallet address --private-key "$SEQ_PUBLISHER_PRIVATE_KEYS"',
    "test",
    script,
  ], {
    env: {
      ...process.env,
      SEQ_PUBLISHER_PRIVATE_KEY: legacyValue,
      SEQ_PUBLISHER_PRIVATE_KEYS: value,
    },
    encoding: "utf8",
  }).trim()

test("the default sequencer uses a prefunded account distinct from the sandbox deployer", () => {
  const publisher = configuredAddress("")
  assert.notEqual(publisher, address(derive(0)))
  assert.equal(publisher, address(derive(9)))
})

test("an explicitly configured publisher is preserved", () => {
  const override = derive(8)
  assert.equal(configuredAddress(override), address(override))
})

test("the legacy publisher override is preserved", () => {
  const override = derive(8)
  assert.equal(configuredAddress("", override), address(override))
})
