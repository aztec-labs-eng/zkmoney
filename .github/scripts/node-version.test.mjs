import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8")
const nvmrc = read(".nvmrc").trim()

test(".nvmrc names an exact Node.js release", () => {
  assert.match(nvmrc, /^\d+\.\d+\.\d+$/)
})

test("the backend image runs the .nvmrc release, pinned by digest", () => {
  const image = read("packages/backend/Dockerfile.service").match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1]
  assert.match(
    image,
    new RegExp(`^node:${nvmrc.replaceAll(".", "\\.")}-trixie-slim@sha256:[0-9a-f]{64}$`),
  )
})

test("the svc_proxy Lambda runs the .nvmrc major", () => {
  const tf = read("iac/modules/app-tier/modules/web-wallet/main.tf")
  const runtime = tf.match(/^\s*runtime\s*=\s*"(nodejs\S+)"$/m)?.[1]
  assert.equal(runtime, `nodejs${nvmrc.split(".")[0]}.x`)
})
