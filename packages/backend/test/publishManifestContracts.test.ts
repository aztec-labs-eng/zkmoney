/**
 * The contracts publish merges an envelope written by another process. Everything asserted here is
 * the boundary between them: a version composed from a stale, foreign, or shapeless envelope is
 * indistinguishable from a good one once it reaches the store.
 */
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")

const TARGET = "staging"
const NETWORK = "testnet"
const SLOT = "0.0.3"
const SHA = "a".repeat(40)
const MANIFEST_URL = "https://env-registry.example/staging.json"
const STACK = "v5"
const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const TIMESTAMP = "2026-08-19T12:00:00Z"
const PROFILE = `${TARGET}-v5.json`

const envelope = (overrides: Record<string, unknown> = {}) => ({
  network: NETWORK,
  slot: SLOT,
  gitSha: SHA,
  oxide: { manifestUrl: MANIFEST_URL, stack: STACK, portal: PORTAL, timestamp: TIMESTAMP },
  contracts: {
    accountFactory: { address: "0x" + "f1".repeat(20) },
    claimFpc: {
      address: "0x" + "0c".repeat(32),
      classId: "0x" + "1c".repeat(32),
      meta: { configHash: "0x" + "3c".repeat(32), policyManifest: { version: 1, entries: [] } },
    },
    paylinkDirect: { classId: "0x" + "2c".repeat(32) },
  },
  vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) },
  ...overrides,
})

let dir: string
let outDir: string
let slicePath: string

const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

const runPublish = (overrides: Record<string, string | undefined> = {}) => {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    MANIFEST_AZTEC_VERSION: "v5",
    MANIFEST_DIR: outDir,
    MANIFEST_SLICE_PATH: slicePath,
    OXIDE_MANIFEST_URL: MANIFEST_URL,
    OXIDE_STACK: STACK,
    READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    ...overrides,
  }
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(merged)) {
    if (value !== undefined) env[key] = value
  }
  return spawnSync("bash", [SCRIPT, "contracts", TARGET, SHA], {
    cwd: REPO_ROOT,
    env,
    encoding: "utf8",
  })
}

const write = (value: unknown) =>
  writeFileSync(slicePath, typeof value === "string" ? value : JSON.stringify(value))

const composed = () => JSON.parse(readFileSync(join(outDir, PROFILE), "utf8"))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "publish-manifest-"))
  outDir = join(dir, "profiles")
  slicePath = join(dir, "run", "contracts.json")
  mkdirSync(join(dir, "bin"))
  mkdirSync(dirname(slicePath))
  // The store facts resolve to NONE, so the compose starts from a skeleton and never touches S3;
  // any aws call at all would mean the publish reached past the boundary under test.
  stub(join(dir, "bin", "read-ssm-facts.sh"), "echo NONE\necho NONE")
  stub(join(dir, "bin", "aws"), 'echo "unexpected aws call: $*" >&2\nexit 1')
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("contracts publish: the envelope must be there", () => {
  it("refuses when no path was handed over", () => {
    write(envelope())
    const { status, stderr } = runPublish({ MANIFEST_SLICE_PATH: undefined })

    expect(status).not.toBe(0)
    expect(stderr).toContain("MANIFEST_SLICE_PATH")
  })

  it("refuses when the deploy wrote nothing", () => {
    const { status, stderr } = runPublish()

    expect(status).not.toBe(0)
    expect(stderr).toContain(slicePath)
    expect(existsSync(join(outDir, PROFILE))).toBe(false)
  })
})

describe("contracts publish: the envelope must have contracts in it", () => {
  const rejected: Array<[string, unknown]> = [
    ["truncated json", '{"network":"testnet","contracts":'],
    ["contracts null", envelope({ contracts: null })],
    ["contracts absent", (({ contracts: _, ...rest }) => rest)(envelope())],
    ["contracts a string", envelope({ contracts: "0xdeadbeef" })],
    ["contracts empty", envelope({ contracts: {} })],
    ["vkeys absent", (({ vkeys: _, ...rest }) => rest)(envelope())],
    ["vkeys empty", envelope({ vkeys: {} })],
    ["vkeys a string", envelope({ vkeys: "0x" + "2e".repeat(32) })],
    ["a vkey hash that is not 32 bytes", envelope({ vkeys: { zkJwtVkeyHash: "0xdeadbeef" } })],
    ["oxide.timestamp absent", envelope({ oxide: { manifestUrl: MANIFEST_URL, stack: STACK } })],
    [
      "oxide.gitSha not a full sha",
      envelope({
        oxide: { manifestUrl: MANIFEST_URL, stack: STACK, timestamp: TIMESTAMP, gitSha: "local" },
      }),
    ],
    [
      "claimFpc without its config meta",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: { address: "0x" + "0c".repeat(32), classId: "0x" + "1c".repeat(32) },
        },
      }),
    ],
    [
      "claimFpc meta without policyManifest",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32),
            classId: "0x" + "1c".repeat(32),
            meta: { configHash: "0x" + "3c".repeat(32) },
          },
        },
      }),
    ],
    [
      "a claimFpc address with a trailing newline",
      envelope({
        contracts: {
          accountFactory: { address: "0x" + "f1".repeat(20) },
          claimFpc: {
            address: "0x" + "0c".repeat(32) + "\n",
            classId: "0x" + "1c".repeat(32),
            meta: { configHash: "0x" + "3c".repeat(32), policyManifest: { version: 1 } },
          },
        },
      }),
    ],
    // Two documents in one file: the merge reads the first, so the second must not be what
    // decides whether the file is acceptable.
    [
      "a second document hiding a bad first one",
      JSON.stringify(envelope({ contracts: null })) + JSON.stringify(envelope()),
    ],
  ]

  for (const [label, value] of rejected) {
    it(`aborts on ${label}`, () => {
      write(value)
      const { status, stderr } = runPublish()

      expect(status).not.toBe(0)
      expect(stderr).toContain("malformed")
      expect(existsSync(join(outDir, PROFILE))).toBe(false)
    })
  }
})

describe("contracts publish: the envelope must describe this deployment", () => {
  const foreign: Array<[string, Record<string, unknown>]> = [
    ["network", { network: "mainnet" }],
    ["slot", { slot: "0.0.2" }],
    ["gitSha", { gitSha: "b".repeat(40) }],
    [
      "oxide.manifestUrl",
      {
        oxide: {
          manifestUrl: "https://elsewhere.example/x.json",
          stack: STACK,
          portal: PORTAL,
          timestamp: TIMESTAMP,
        },
      },
    ],
    [
      "oxide.stack",
      { oxide: { manifestUrl: MANIFEST_URL, stack: "v4", portal: PORTAL, timestamp: TIMESTAMP } },
    ],
  ]

  for (const [field, override] of foreign) {
    it(`aborts when ${field} belongs to another deployment`, () => {
      write(envelope(override))
      const { status, stderr } = runPublish()

      expect(status).not.toBe(0)
      expect(stderr).toContain(field)
      expect(existsSync(join(outDir, PROFILE))).toBe(false)
    })
  }
})

describe("contracts publish: composition", () => {
  it("takes contracts and vkeys from the envelope and pins the entry the deploy read", () => {
    write(envelope())
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)

    const version = composed().versions["0.1.0"]
    expect(version.contracts).toEqual(envelope().contracts)
    expect(version.vkeys).toEqual(envelope().vkeys)
    expect(version.oxide).toEqual({
      manifestUrl: MANIFEST_URL,
      stack: STACK,
      expectedEntryTimestamp: TIMESTAMP,
    })
  })

  it("pins the entry's commit too when the envelope names one", () => {
    const oxideSha = "b".repeat(40)
    write(
      envelope({
        oxide: {
          manifestUrl: MANIFEST_URL,
          stack: STACK,
          portal: PORTAL,
          timestamp: TIMESTAMP,
          gitSha: oxideSha,
        },
      }),
    )
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].oxide).toEqual({
      manifestUrl: MANIFEST_URL,
      stack: STACK,
      expectedGitSha: oxideSha,
      expectedEntryTimestamp: TIMESTAMP,
    })
  })

  it("publishes an envelope without an accountFactory entry — the factory is oxide's", () => {
    const doc = envelope()
    delete (doc.contracts as Record<string, unknown>).accountFactory
    write(doc)
    const { status, stderr } = runPublish()
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].contracts).not.toHaveProperty("accountFactory")
  })

  it("merges no envelope key beyond contracts and vkeys", () => {
    write(envelope())
    expect(runPublish().status).toBe(0)

    const version = composed().versions["0.1.0"]
    expect(version).not.toHaveProperty("network")
    expect(version).not.toHaveProperty("slot")
    expect(Object.keys(version).sort()).toEqual([
      "contracts",
      "deployedAt",
      "gitSha",
      "oxide",
      "schemaVersion",
      "vkeys",
    ])
  })
})

describe("finalize: the store accepts only what the validator accepts", () => {
  const runFinalize = () => {
    const merged: Record<string, string | undefined> = {
      ...process.env,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_DIR: outDir,
      READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    }
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(merged)) {
      if (value !== undefined) env[key] = value
    }
    return spawnSync("bash", [SCRIPT, "finalize", TARGET, SHA], {
      cwd: REPO_ROOT,
      env,
      encoding: "utf8",
    })
  }

  it("refuses to publish an unpromoted skeleton whose current resolves nowhere", () => {
    write(envelope())
    expect(runPublish().status).toBe(0)

    const { status, stderr } = runFinalize()

    expect(status).not.toBe(0)
    expect(stderr).toContain("refusing to publish")
  })
})

describe("the handoff the deploy and the publish share", () => {
  const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8")

  it("names the same variables on both sides of every hop", () => {
    const deployctl = read("scripts/deployctl")
    const contractsDeploy = read(".github/scripts/contracts-deploy.sh")
    const publishManifest = read(".github/scripts/publish-manifest.sh")
    const deployCli = read("packages/backend/scripts/deploy.ts")

    for (const source of [deployctl, contractsDeploy, deployCli, publishManifest]) {
      expect(source).toContain("MANIFEST_SLICE_PATH")
    }
    for (const source of [deployctl, contractsDeploy, deployCli]) {
      expect(source).toContain("DEPLOY_SOURCE_COMMIT")
    }
    // The deploy's own tuple read has to resolve the stack the profile records, or the envelope
    // and the composed oxide block come from different reads. The pin must be UNCONDITIONAL
    // (a pre-set OXIDE_VERSION surviving would validate one tuple and publish against another),
    // with divergence rejected rather than resolved by precedence.
    expect(contractsDeploy).toMatch(/export OXIDE_VERSION="\$\{OXIDE_STACK\}"/)
    expect(contractsDeploy).toMatch(/OXIDE_VERSION.*OXIDE_STACK.*disagree/)
  })

  it("allocates the run directory before anything writes into it", () => {
    const deployctl = read("scripts/deployctl")

    expect(deployctl.indexOf("mkdir -p")).toBeLessThan(deployctl.indexOf("mktemp -d"))
    expect(deployctl).toContain("trap 'rm -rf \"${run_dir}\"' EXIT")
  })
})

describe("contracts publish: portal pin (v4)", () => {
  it("records oxide.portal and the entry's label as stack", () => {
    write(envelope())
    const { status, stderr } = runPublish({
      OXIDE_STACK: undefined,
      OXIDE_PORTAL: PORTAL.toLowerCase(),
    })
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].oxide).toEqual({
      manifestUrl: MANIFEST_URL,
      stack: STACK,
      portal: PORTAL,
      expectedEntryTimestamp: TIMESTAMP,
    })
  })

  it("aborts when the envelope's portal is not the pinned one", () => {
    write(envelope())
    const { status, stderr } = runPublish({
      OXIDE_STACK: undefined,
      OXIDE_PORTAL: "0x" + "1".repeat(40),
    })
    expect(status).toBe(1)
    expect(stderr).toContain("oxide.portal")
  })

  it("aborts when the envelope carries no portal", () => {
    const { oxide, ...rest } = envelope()
    write({ ...rest, oxide: { manifestUrl: MANIFEST_URL, stack: STACK, timestamp: TIMESTAMP } })
    const { status, stderr } = runPublish()
    expect(status).toBe(1)
    expect(stderr).toContain("malformed contracts envelope")
  })

  it("refuses to run with neither OXIDE_PORTAL nor OXIDE_STACK", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_STACK: undefined })
    expect(status).toBe(1)
    expect(stderr).toContain("OXIDE_PORTAL or OXIDE_STACK")
  })
})
