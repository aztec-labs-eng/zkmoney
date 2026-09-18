import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { test } from "node:test"
const revision = "a".repeat(40)
const id = createHash("sha256")
  .update(JSON.stringify({ revision, service: "account-service", target: "staging" }))
  .digest("hex")
const input = {
  REF: "refs/heads/desired",
  SOURCE_REVISION: revision,
  DESIRED_REVISION: revision,
  DESIRED_REQUEST_ID: id,
  BUILD_ONLY: "true",
  SERVICES: "account-service",
}
const run = (env) =>
  execFileSync(
    process.execPath,
    [new URL("./backend-dispatch-guard.mjs", import.meta.url).pathname],
    { env: { ...process.env, ...env }, stdio: "pipe" },
  )
test("a checked desired revision can build only the account-service image", () => {
  run(input)
})
for (const change of [
  { BUILD_ONLY: "false" },
  { SERVICES: "" },
  { SERVICES: "account-service,zkmoney-api" },
  { SOURCE_REVISION: "b".repeat(40) },
  { DESIRED_REQUEST_ID: "b".repeat(64) },
  { DESIRED_REVISION: "bad" },
]) {
  test(`rejects changed desired inputs ${JSON.stringify(change)}`, () => {
    assert.throws(() => run({ ...input, ...change }))
  })
}
test("canonical next deployment retains its existing modes", () => {
  for (const buildOnly of ["true", "false"])
    run({
      ...input,
      REF: "refs/heads/next",
      DESIRED_REVISION: "",
      DESIRED_REQUEST_ID: "",
      BUILD_ONLY: buildOnly,
      SERVICES: "",
    })
})
test("other refs cannot enter the ordinary deployment path", () => {
  assert.throws(() => run({ ...input, DESIRED_REVISION: "", DESIRED_REQUEST_ID: "" }))
})
