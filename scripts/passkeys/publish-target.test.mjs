import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

function walletPublish(t, target, slot, preview) {
  const directory = mkdtempSync(join(tmpdir(), "wallet-publish-rp-"))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  for (const file of [".github/scripts/web-wallet-publish.sh", "scripts/passkeys/assert-target.mjs"]) {
    const destination = join(directory, file)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(new URL(`../../${file}`, import.meta.url), destination)
  }
  const dist = join(directory, "packages/web-wallet/dist")
  mkdirSync(dist, { recursive: true })
  writeFileSync(join(dist, "passkey-target.json"), JSON.stringify(target))
  // No index.html: a correctly targeted fixture must stop before any external command.
  return spawnSync("bash", [join(directory, ".github/scripts/web-wallet-publish.sh"), slot, ...preview], {
    encoding: "utf8",
    timeout: 10000,
  })
}

for (const [slot, preview, environment, rpId] of [
  ["prod", [], "production", "zk.money"],
  ["staging", [], "staging", "staging.zk.money"],
  ["staging", ["wallet-pr-1472"], "preview", "staging.zk.money"],
]) {
  test(`wallet publisher checks the ${environment} destination before publication`, (t) => {
    const mismatch = environment === "production"
      ? { environment: "staging", rpId: "staging.zk.money" }
      : { environment: "production", rpId: "zk.money" }
    const rejected = walletPublish(t, mismatch, slot, preview)
    assert.notEqual(rejected.status, 0)
    assert.match(
      rejected.stderr,
      environment === "production"
        ? /expected production \/ zk\.money/
        : /zk\.money passkey RP may only ship in production builds/,
    )
    const accepted = walletPublish(t, { environment, rpId }, slot, preview)
    assert.equal(accepted.status, 1)
    assert.match(accepted.stdout, new RegExp(`Passkey target verified: ${environment}`))
    assert.match(accepted.stderr, /no packages\/web-wallet\/dist\/index\.html/)
  })
}
