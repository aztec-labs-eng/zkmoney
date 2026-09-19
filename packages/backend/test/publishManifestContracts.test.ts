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
const MANIFEST_URL = "https://env-registry.example/staging.v4.json"
const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"
const TIMESTAMP = "2026-08-19T12:00:00Z"
const PROFILE = `${TARGET}-v5.json`

const envelope = (overrides: Record<string, unknown> = {}) => ({
  network: NETWORK,
  slot: SLOT,
  gitSha: SHA,
  oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL, timestamp: TIMESTAMP },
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
    OXIDE_PORTAL: PORTAL,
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
    ["oxide.timestamp absent", envelope({ oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL } })],
    [
      "oxide.gitSha not a full sha",
      envelope({
        oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL, timestamp: TIMESTAMP, gitSha: "local" },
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
          portal: PORTAL,
          timestamp: TIMESTAMP,
        },
      },
    ],
    [
      "oxide.portal",
      { oxide: { manifestUrl: MANIFEST_URL, portal: "0x" + "1".repeat(40), timestamp: TIMESTAMP } },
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
    expect(version.oxide).toEqual({ manifestUrl: MANIFEST_URL, portal: PORTAL })
  })

  it("pins the entry's commit too when the envelope names one", () => {
    const oxideSha = "b".repeat(40)
    write(
      envelope({
        oxide: {
          manifestUrl: MANIFEST_URL,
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
      portal: PORTAL,
      expectedGitSha: oxideSha,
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
  const runFinalize = (overrides: Record<string, string | undefined> = {}) => {
    const merged: Record<string, string | undefined> = {
      ...process.env,
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_DIR: outDir,
      READ_SSM_FACTS_BIN: join(dir, "bin", "read-ssm-facts.sh"),
      PROFILE_COMPATIBILITY_BIN: join(dir, "bin", "profile-compatibility.sh"),
      PATH: `${join(dir, "bin")}:${process.env.PATH}`,
      ...overrides,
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

  it("refuses a composed document whose only entry is missing a layer's slice", () => {
    write(envelope())
    expect(runPublish().status).toBe(0)

    const { status, stderr } = runFinalize()

    expect(status).not.toBe(0)
    expect(stderr).toContain("refusing to publish")
  })

  describe("the store protocol: version objects are create-only, current.json is a copy", () => {
    const VERSION_KEY = "profiles/v5/0.1.0.json"
    const CURRENT_KEY = "profiles/v5/current.json"
    const fullProfile = () => ({
      profileId: `${TARGET}-v5`,
      network: NETWORK,
      publishedAt: "2026-08-13T00:00:00Z",
      shared: { l1ChainId: 11155111, xmtpEnv: "dev", rollupVersion: "1821665230" },
      current: "0.1.0",
      versions: {
        "0.1.0": {
          schemaVersion: "1",
          gitSha: SHA,
          deployedAt: "2026-08-19T08:11:59Z",
          nodeUrl: "https://node.example",
          l1RpcUrl: "https://l1.example",
          accountServiceUrl: "https://account.example",
          zkmoneyApiUrl: "https://api.example",
          paylinkDomain: "https://paylink.example",
          oxide: { manifestUrl: MANIFEST_URL, portal: PORTAL },
          contracts: {
            claimFpc: envelope().contracts.claimFpc,
            paylinkDirect: envelope().contracts.paylinkDirect,
          },
          vkeys: envelope().vkeys,
        },
      },
    })
    // The same version, published a day earlier: the shape of a same-commit re-run.
    const republished = () => ({ ...fullProfile(), publishedAt: "2026-08-12T00:00:00Z" })
    const recorded = (name: string) =>
      existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : ""

    /**
     * The stubbed store. head-object answers from `state`, and flips to present once a put-object
     * succeeds, as S3 would; get-object hands back `stored` rendered the way finalize renders its
     * own file, so byte identity is decided by content alone. Every write records its argv.
     */
    const stubStore = ({
      state,
      owner = SHA,
      stored = fullProfile(),
      put = "ok",
      canonical = "unmanaged",
      compatible = true,
    }: {
      state: "present" | "absent"
      owner?: string
      stored?: unknown
      put?: "ok" | "conflict" | "denied"
      canonical?: "unmanaged" | "owned"
      compatible?: boolean
    }) => {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(join(dir, "store.json"), JSON.stringify(stored))
      stub(join(dir, "bin", "read-ssm-facts.sh"), "echo test-bucket\necho DIST1")
      stub(
        join(dir, "bin", "profile-compatibility.sh"),
        `printf '%s\\n' "$@" > "${dir}/compatibility-args"\nexit ${compatible ? 0 : 1}`,
      )
      stub(
        join(dir, "bin", "aws"),
        `case "$1 $2" in
  "s3api head-object")
    if [ "${state}" = present ] || [ -e "${dir}/written" ]; then
      echo '{"ETag":"\\"etag-1\\"","Metadata":{"gitsha":"${owner}"}}'; exit 0
    fi
    echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254 ;;
  "s3api get-object")
    case " $* " in
      *" releases/canonical-lock.json "*)
        if [ "${canonical}" = owned ]; then exit 0; fi
        echo "An error occurred (NoSuchKey) when calling the GetObject operation: The specified key does not exist." >&2; exit 254 ;;
    esac
    jq . "${dir}/store.json" > "\${@: -1}" ;;
  "s3api put-object")
    printf '%s\\n' "$@" > "${dir}/put-args"
    if [ "${put}" = conflict ]; then echo "An error occurred (PreconditionFailed) when calling the PutObject operation: At least one of the pre-conditions you specified did not hold" >&2; exit 254; fi
    if [ "${put}" = denied ]; then echo "An error occurred (AccessDenied) when calling the PutObject operation: Access Denied" >&2; exit 254; fi
    touch "${dir}/written"; echo '{"ETag":"\\"etag-put\\""}' ;;
  "s3api copy-object") printf '%s\\n' "$@" > "${dir}/copy-args" ;;
  "cloudfront create-invalidation") printf '%s\\n' "$@" >> "${dir}/invalidations"; echo I-1 ;;
  "cloudfront wait") printf '%s\\n' "$@" > "${dir}/wait-args" ;;
  *) echo "unexpected aws call: $*" >&2; exit 1 ;;
esac`,
      )
      writeFileSync(join(outDir, PROFILE), JSON.stringify(fullProfile()))
    }

    it("refuses before any write when saved releases own canonical staging", () => {
      stubStore({ state: "absent", canonical: "owned" })
      const { status, stderr } = runFinalize()
      expect(status).not.toBe(0)
      expect(stderr).toContain("Canonical staging is owned by saved releases")
      expect(existsSync(join(dir, "put-args"))).toBe(false)
    })

    it("refuses before any write when the composed document does not fit the deployment it pins", () => {
      for (const [env, check] of [
        [{}, "prepare"],
        [{ PROMOTE: "true", EXPECTED_CURRENT_ETAG: "ABSENT" }, "runtime"],
      ] as const) {
        stubStore({ state: "absent", compatible: false })
        const { status, stderr } = runFinalize(env)
        expect(status).not.toBe(0)
        expect(stderr).toContain("does not fit the Oxide deployment it pins")
        expect(recorded("compatibility-args")).toBe(
          `${join(outDir, PROFILE)}\n${TARGET}-v5\n${NETWORK}\n${check}\n`,
        )
        expect(existsSync(join(dir, "put-args"))).toBe(false)
        expect(existsSync(join(dir, "copy-args"))).toBe(false)
      }
    })

    it("creates the version object with If-None-Match and this commit's gitsha when the store has none", () => {
      stubStore({ state: "absent" })
      const { status, stderr, stdout } = runFinalize()
      expect(status, stderr).toBe(0)
      expect(recorded("compatibility-args")).toContain(`${TARGET}-v5\n${NETWORK}\nprepare\n`)
      expect(recorded("put-args")).toContain(`--key\n${VERSION_KEY}`)
      expect(recorded("put-args")).toContain("--if-none-match\n*")
      expect(recorded("put-args")).toContain(`--metadata\ngitsha=${SHA}`)
      expect(stdout).toContain(`published s3://test-bucket/${VERSION_KEY}`)
      expect(existsSync(join(dir, "invalidations"))).toBe(false)
      expect(existsSync(join(dir, "copy-args"))).toBe(false)
    })

    it("leaves an identical version object alone", () => {
      stubStore({ state: "present" })
      const { status, stderr, stdout } = runFinalize()
      expect(status, stderr).toBe(0)
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      expect(stdout).toContain(`unchanged s3://test-bucket/${VERSION_KEY}`)
      expect(existsSync(join(dir, "invalidations"))).toBe(false)
    })

    it("corrects this commit's version with If-Match on the ETag it read, then waits for the edge to drop the old body", () => {
      stubStore({ state: "present", stored: republished() })
      const { status, stderr } = runFinalize()
      expect(status, stderr).toBe(0)
      expect(recorded("put-args")).toContain('--if-match\n"etag-1"')
      expect(recorded("invalidations")).toContain(`--paths\n/${VERSION_KEY}`)
      expect(recorded("wait-args")).toContain("invalidation-completed")
      expect(recorded("wait-args")).toContain("--id\nI-1")
    })

    it("refuses to promote a version whose stored bytes differ from the composed ones", () => {
      stubStore({ state: "present", stored: republished() })
      const { status, stderr } = runFinalize({ PROMOTE: "true" })
      expect(status).not.toBe(0)
      expect(stderr).toContain("differs from the version the services rolled on")
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      expect(existsSync(join(dir, "copy-args"))).toBe(false)
    })

    it("refuses a version key another commit owns, before any write", () => {
      stubStore({ state: "present", owner: "b".repeat(40) })
      const { status, stderr } = runFinalize()
      expect(status).not.toBe(0)
      expect(stderr).toContain("already belongs to gitSha bbbbbbbb")
      expect(stderr).toContain("recompose")
      expect(existsSync(join(dir, "put-args"))).toBe(false)
    })

    it("refuses when the object moved between the read and the write, and asks for a re-run", () => {
      stubStore({ state: "present", stored: republished(), put: "conflict" })
      const { status, stderr } = runFinalize()
      expect(status).not.toBe(0)
      expect(stderr).toContain("changed since it was read")
    })

    it("keeps every other store error fatal, as itself", () => {
      stubStore({ state: "present", stored: republished(), put: "denied" })
      const { status, stderr } = runFinalize()
      expect(status).not.toBe(0)
      expect(stderr).toContain("AccessDenied")
      expect(stderr).not.toContain("changed since it was read")
    })

    it("promotes by copying the stored version onto current.json under its ETag, invalidating only that path", () => {
      stubStore({ state: "present" })
      const { status, stderr, stdout } = runFinalize({
        PROMOTE: "true",
        EXPECTED_CURRENT_ETAG: '"current-etag"',
      })
      expect(status, stderr).toBe(0)
      expect(existsSync(join(dir, "put-args"))).toBe(false)
      const copy = recorded("copy-args")
      expect(copy).toContain(`--key\n${CURRENT_KEY}`)
      expect(copy).toContain(`--copy-source\ntest-bucket/${VERSION_KEY}`)
      expect(copy).toContain('--copy-source-if-match\n"etag-1"')
      expect(copy).toContain('--if-match\n"current-etag"')
      expect(copy).toContain("--cache-control\npublic, max-age=60, must-revalidate")
      expect(recorded("invalidations")).toContain(`--paths\n/${CURRENT_KEY}`)
      expect(recorded("invalidations")).not.toContain(`/${VERSION_KEY}`)
      expect(stdout).toContain("promoted: current → 0.1.0")
    })

    it("a first publish that also promotes creates the version, then copies it", () => {
      stubStore({ state: "absent" })
      const { status, stderr } = runFinalize({
        PROMOTE: "true",
        EXPECTED_CURRENT_ETAG: "ABSENT",
      })
      expect(status, stderr).toBe(0)
      expect(recorded("put-args")).toContain("--if-none-match\n*")
      expect(recorded("copy-args")).toContain(`--copy-source\ntest-bucket/${VERSION_KEY}`)
      expect(recorded("copy-args")).toContain('--copy-source-if-match\n"etag-put"')
      expect(recorded("copy-args")).toContain("--if-none-match\n*")
    })

    it("promotes only under the ETag of the bytes it checked, never one read again later", () => {
      stubStore({ state: "present" })
      const { status, stderr } = runFinalize({ PROMOTE: "true", EXPECTED_CURRENT_ETAG: '"cur-1"' })
      expect(status, stderr).toBe(0)
      expect(recorded("compatibility-args")).toContain("runtime\n")
      expect(recorded("copy-args")).toContain('--copy-source-if-match\n"etag-1"')
      const source = readFileSync(SCRIPT, "utf8")
      const promote = source.slice(
        source.indexOf('if [ "${PROMOTE:-false}" = true ]; then\n    expected_current_etag'),
      )
      expect(promote).not.toContain("head_key")
    })
  })
})

describe("the handoff the deploy and the publish share", () => {
  const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8")

  it("names the same variables on both sides of every hop", () => {
    const deployctl = read("scripts/deployctl")
    const contractsDeploy = read(".github/scripts/contracts-deploy.sh")
    const publishManifest = read(".github/scripts/publish-manifest.sh")
    const deployCli = read("packages/backend/scripts/deploy.ts")
    const factoryGate = read(".github/scripts/check-manifest-factory.sh")
    const tupleRead = read("packages/backend/src/oxideEnv.ts")

    for (const source of [deployctl, contractsDeploy, deployCli, publishManifest]) {
      expect(source).toContain("MANIFEST_SLICE_PATH")
    }
    for (const source of [deployctl, contractsDeploy, deployCli]) {
      expect(source).toContain("DEPLOY_SOURCE_COMMIT")
    }
    // The gate, the deploy's tuple read and the publish all pin by the one OXIDE_PORTAL, so the
    // envelope and the composed oxide block can only come from the same entry.
    for (const source of [factoryGate, tupleRead, publishManifest]) {
      expect(source).toContain("OXIDE_PORTAL")
    }
    for (const source of [contractsDeploy, factoryGate, tupleRead, publishManifest]) {
      expect(source).not.toContain("OXIDE_VERSION")
    }
  })

  it("parses the seed and computes the carry before anything touches the chain", () => {
    const deploy = read("packages/backend/src/deploy.ts")
    const firstChainWrite = deploy.indexOf("bootstrapPasswordFpcForDeploy(")
    expect(firstChainWrite).toBeGreaterThan(0)
    expect(deploy.indexOf("readSeedEnvelope(")).toBeGreaterThan(0)
    expect(deploy.indexOf("readSeedEnvelope(")).toBeLessThan(
      deploy.indexOf("carryRetiredClaimFpc("),
    )
    expect(deploy.indexOf("carryRetiredClaimFpc(")).toBeLessThan(firstChainWrite)
    expect(firstChainWrite).toBeLessThan(deploy.indexOf("await runDeployment("))
  })

  it("allocates the run directory before anything writes into it", () => {
    const deployctl = read("scripts/deployctl")

    expect(deployctl.indexOf("mkdir -p")).toBeLessThan(deployctl.indexOf("mktemp -d"))
    expect(deployctl).toContain("trap 'rm -rf \"${run_dir}\"' EXIT")
  })
})

describe("contracts publish: portal pin", () => {
  it("compares the pinned portal case-insensitively and records the envelope's spelling", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_PORTAL: PORTAL.toLowerCase() })
    expect(status, stderr).toBe(0)
    expect(composed().versions["0.1.0"].oxide.portal).toBe(PORTAL)
  })

  it("aborts when the envelope's portal is not the pinned one", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_PORTAL: "0x" + "1".repeat(40) })
    expect(status).toBe(1)
    expect(stderr).toContain("oxide.portal")
  })

  it("aborts when the envelope carries no portal", () => {
    const { oxide, ...rest } = envelope()
    write({ ...rest, oxide: { manifestUrl: MANIFEST_URL, timestamp: TIMESTAMP } })
    const { status, stderr } = runPublish()
    expect(status).toBe(1)
    expect(stderr).toContain("malformed contracts envelope")
  })

  it("refuses to run without OXIDE_PORTAL", () => {
    write(envelope())
    const { status, stderr } = runPublish({ OXIDE_PORTAL: undefined })
    expect(status).toBe(1)
    expect(stderr).toContain("OXIDE_PORTAL")
  })
})
