/**
 * Finalize is the deploy's only store write and the only place `current` moves. The workflow now
 * asks for a promote only when both slice layers ran, so the refusal below is the backstop: it is
 * what stops `deployctl all deploy --skip-* --promote`, or a weakened workflow condition, from
 * pointing `current` at a version that was never fully composed.
 */
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")

const TARGET = "staging"
const SHA = "a".repeat(40)
const PROFILE = `${TARGET}-v5.json`
const PRIOR = "0.4.0"
const VER = "0.5.0"
const SEEDED_AT = "2026-08-20T00:00:00Z"

const INFRA = {
  nodeUrl: "https://node.example",
  l1RpcUrl: "https://l1.example",
  accountServiceUrl: "https://account.example",
  zkmoneyApiUrl: "https://zkmoney.example",
  paylinkDomain: "https://paylink.example",
}
const CONTRACTS = {
  contracts: { claimFpc: { classId: "0x" + "1c".repeat(32) } },
  oxide: {
    manifestUrl: "https://env-registry.example/staging.json",
    stack: "v5",
    expectedEntryTimestamp: "2026-08-22T00:00:00Z",
  },
}

let dir: string
let outDir: string

const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

const seed = (slices: Record<string, unknown>) =>
  writeFileSync(
    join(outDir, PROFILE),
    JSON.stringify({
      profileId: "staging-v5",
      network: "testnet",
      publishedAt: SEEDED_AT,
      shared: { l1ChainId: 11155111, xmtpEnv: "dev" },
      current: PRIOR,
      versions: {
        [PRIOR]: { schemaVersion: "1", gitSha: "b".repeat(40) },
        [VER]: { schemaVersion: "1", gitSha: SHA, deployedAt: "2026-08-22T00:00:00Z", ...slices },
      },
    }),
  )

const finalize = (promote: boolean) =>
  spawnSync("bash", [SCRIPT, "finalize", TARGET, SHA], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_DIR: outDir,
      READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      ...(promote ? { PROMOTE: "true" } : {}),
    },
  })

const published = () => JSON.parse(readFileSync(join(outDir, PROFILE), "utf8"))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "publish-manifest-finalize-"))
  outDir = join(dir, "profiles")
  mkdirSync(join(dir, "bin"))
  mkdirSync(outDir)
  // NONE facts keep the store out of it: finalize composes locally and never reaches S3.
  stub(join(dir, "bin", "read-ssm-facts.sh"), "echo NONE\necho NONE")
  stub(join(dir, "bin", "aws"), 'echo "unexpected aws call: $*" >&2\nexit 1')
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("finalize: `current` only ever names a fully-composed version", () => {
  const partial: Array<[string, Record<string, unknown>]> = [
    ["the contracts slice", INFRA],
    ["the infra slice", CONTRACTS],
    ["both slices", {}],
  ]

  for (const [label, slices] of partial) {
    it(`refuses to promote, and writes nothing, when ${label} is absent`, () => {
      seed(slices)
      const { status, stderr } = finalize(true)

      expect(status).not.toBe(0)
      expect(stderr).toContain("refusing to promote")
      expect(published().current).toBe(PRIOR)
      // The write comes after the check, so an untouched timestamp proves it never happened.
      expect(published().publishedAt).toBe(SEEDED_AT)
    })
  }

  it("promotes once the entry carries every slice", () => {
    seed({ ...INFRA, ...CONTRACTS })
    const { status, stdout, stderr } = finalize(true)

    expect(status, stderr).toBe(0)
    expect(stdout).toContain(`current → ${VER}`)
    expect(published().current).toBe(VER)
  })

  it("publishes a partial entry unpromoted when no promote was asked for", () => {
    seed(INFRA)
    const { status, stderr } = finalize(false)

    expect(status, stderr).toBe(0)
    expect(published().current).toBe(PRIOR)
    expect(published().publishedAt).not.toBe(SEEDED_AT)
  })
})
