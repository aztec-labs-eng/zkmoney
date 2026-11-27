import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"

const root = new URL("../../", import.meta.url)
const read = (path) => readFileSync(new URL(path, root), "utf8")
const tracked = (...pathspecs) =>
  execFileSync("git", ["ls-files", ...pathspecs], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
const nvmrc = read(".nvmrc").trim()
const major = nvmrc.split(".")[0]

test(".nvmrc names an exact Node.js release", () => {
  assert.match(nvmrc, /^\d+\.\d+\.\d+$/)
})

test("CI runs the .nvmrc release", { skip: !process.env.CI }, () => {
  assert.equal(process.version, `v${nvmrc}`)
})

test("the backend image runs the .nvmrc release, pinned by digest", () => {
  const image = read("packages/backend/Dockerfile.service").match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1]
  assert.match(
    image,
    new RegExp(`^node:${nvmrc.replaceAll(".", "\\.")}-trixie-slim@sha256:[0-9a-f]{64}$`),
  )
})

test("the Oxide periphery images run the .nvmrc release, pinned by digest", () => {
  const image = read("packages/backend/Dockerfile.oxide-periphery").match(/^ARG NODE_IMAGE=(\S+)$/m)?.[1]
  assert.match(
    image,
    new RegExp(`^node:${nvmrc.replaceAll(".", "\\.")}-trixie-slim@sha256:[0-9a-f]{64}$`),
  )
})

test("the svc_proxy Lambda runs the .nvmrc major", () => {
  const tf = read("iac/modules/app-tier/modules/web-wallet/main.tf")
  const runtime = tf.match(/^\s*runtime\s*=\s*"(nodejs\S+)"$/m)?.[1]
  assert.equal(runtime, `nodejs${major}.x`)
})

test("every engines.node names the .nvmrc major", () => {
  for (const path of tracked("*package.json")) {
    const node = JSON.parse(read(path)).engines?.node
    if (node) assert.equal(node, `${major}.x`, path)
  }
})

test("no workflow sets a Node.js version of its own", () => {
  for (const path of tracked(".github/*.yml", "public-export/overlay/.github/*.yml")) {
    for (const line of read(path).split("\n")) {
      assert.doesNotMatch(line, /\bnode-version:\s*(?!\$\{\{)\S/, path)
    }
  }
})
