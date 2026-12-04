import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const script = join(repoRoot, "packages/tooling/deployctl/bash/contracts/fetch_deploy_params.sh")
const key = "0x" + "a1".repeat(32)
const param = "/obsidion/dev/account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY"
const otherSecret = "fake-admin-secret"
const otherParam = "/obsidion/dev/deploy/ADMIN_SECRET_KEY"

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fetch-deploy-params-"))
  mkdirSync(join(dir, "bin"))
  const aws = join(dir, "bin", "aws")
  writeFileSync(
    aws,
    `#!/usr/bin/env bash
case "$*" in
  "ssm get-parameter --region eu-west-2 --name ${param} --with-decryption --query Parameter.Value --output text") printf '%s\\n' '${key}' ;;
  "ssm get-parameter --region eu-west-2 --name ${otherParam} --with-decryption --query Parameter.Value --output text") printf '%s\\n' '${otherSecret}' ;;
  *) exit 1 ;;
esac
`,
  )
  chmodSync(aws, 0o755)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const run = (inActions: boolean) => {
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    GITHUB_ENV: join(dir, "github-env"),
    PARAMS:
      "/obsidion/dev/account-service/ OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY DOMAIN_OWNER_KEY_ALIAS\n/obsidion/dev/deploy/ ADMIN_SECRET_KEY",
  }
  if (inActions) env.GITHUB_ACTIONS = "true"
  else delete env.GITHUB_ACTIONS

  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  expect(result.status, result.stderr).toBe(0)
  expect(readFileSync(env.GITHUB_ENV, "utf8")).toBe(
    `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY=${key}\nDOMAIN_OWNER_KEY_ALIAS=${key}\nADMIN_SECRET_KEY=${otherSecret}\n`,
  )
  return result.stdout
}

describe("domain-owner deploy parameter", () => {
  it("keeps the raw domain-owner key off local stdout", () => {
    expect(run(false)).toBe("")
  })

  it("keeps the raw domain-owner key off GitHub Actions stdout", () => {
    expect(run(true)).toBe(`::add-mask::${otherSecret}\n`)
  })
})
