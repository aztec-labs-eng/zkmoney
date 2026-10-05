import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const script = join(repoRoot, ".github/scripts/fetch-deploy-params.sh")
const key = "0x" + "a1".repeat(32)
const param = "/obsidion/dev/account-service/OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY"

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fetch-deploy-params-"))
  mkdirSync(join(dir, "bin"))
  const aws = join(dir, "bin", "aws")
  writeFileSync(
    aws,
    `#!/usr/bin/env bash\n[ "$*" = "ssm get-parameter --region eu-west-2 --name ${param} --with-decryption --query Parameter.Value --output text" ] || exit 1\nprintf '%s\\n' '${key}'\n`,
  )
  chmodSync(aws, 0o755)
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

const run = (inActions: boolean) => {
  const env = {
    ...process.env,
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    GITHUB_ENV: join(dir, "github-env"),
    PARAMS: "/obsidion/dev/account-service/ OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY",
  }
  if (inActions) env.GITHUB_ACTIONS = "true"
  else delete env.GITHUB_ACTIONS

  const result = spawnSync("bash", [script], { env, encoding: "utf8" })
  expect(result.status, result.stderr).toBe(0)
  expect(readFileSync(env.GITHUB_ENV, "utf8")).toBe(
    `OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY=${key}\n`,
  )
  return result.stdout
}

describe("deploy parameter masking", () => {
  it("keeps the raw domain-owner key off local stdout", () => {
    expect(run(false)).toBe("")
  })

  it("masks the raw domain-owner key in GitHub Actions", () => {
    expect(run(true)).toBe(`::add-mask::${key}\n`)
  })
})
