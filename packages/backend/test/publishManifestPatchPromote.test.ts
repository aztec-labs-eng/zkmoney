/**
 * The two ways a profile changes outside a full deploy. A PATCH run ships one slice and inherits
 * the rest, so what it publishes must still be a whole entry; `promote` moves `current` onto an
 * entry the store already holds, so it must refuse anything it cannot prove is whole. Both write
 * the store, so both are driven here against a stubbed aws rather than trusted by reading.
 *
 * A version id is strictly `vx.y.z`. Ids the schema's looser rule admits — `v5`, or the
 * unprefixed `0.1.0` the live staging document still holds — must be skipped when ordering, not
 * choked on, which is what the `tonumber` this replaced did.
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
const OLD_SHA = "b".repeat(40)
const MANIFEST_URL = "https://env-registry.example/staging.json"
const STACK = "v5"
const TIMESTAMP = "2026-08-19T12:00:00Z"
const PROFILE = `${TARGET}-v5.json`

const INFRA = {
  nodeUrl: "https://node.example",
  l1RpcUrl: "https://l1.example",
  accountServiceUrl: "https://account.example",
  zkmoneyApiUrl: "https://zkmoney.example",
  paylinkDomain: "https://paylink.example",
}
const CONTRACTS = {
  contracts: { claimFpc: { classId: "0x" + "9c".repeat(32) } },
  oxide: { manifestUrl: MANIFEST_URL, stack: STACK, expectedEntryTimestamp: TIMESTAMP },
}
const complete = (gitSha = OLD_SHA) => ({ schemaVersion: "1", gitSha, ...INFRA, ...CONTRACTS })

const envelope = () => ({
  network: NETWORK,
  slot: SLOT,
  gitSha: SHA,
  oxide: { manifestUrl: MANIFEST_URL, stack: STACK, timestamp: TIMESTAMP },
  contracts: { claimFpc: { address: "0x" + "0c".repeat(32), classId: "0x" + "1c".repeat(32) } },
  vkeys: { zkJwtVkeyHash: "0x" + "2e".repeat(32) },
})

const profile = (current: string, versions: Record<string, unknown>) => ({
  profileId: "staging-v5",
  network: NETWORK,
  publishedAt: "2026-08-20T00:00:00Z",
  shared: { l1ChainId: 11155111, xmtpEnv: "dev" },
  current,
  versions,
})

let dir: string
let outDir: string
let slicePath: string
let storeFixture: string
let storeWritten: string
let invalidated: string

const stub = (path: string, body: string) => {
  writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
  chmodSync(path, 0o755)
}

/** Runs the script with the store either absent (facts NONE) or backed by `storeFixture`. */
const run = (args: string[], env: Record<string, string | undefined> = {}, store = false) => {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    MANIFEST_AZTEC_VERSION: "v5",
    MANIFEST_DIR: outDir,
    MANIFEST_SLICE_PATH: slicePath,
    OXIDE_MANIFEST_URL: MANIFEST_URL,
    OXIDE_STACK: STACK,
    STORE_FIXTURE: storeFixture,
    STORE_WRITTEN: storeWritten,
    INVALIDATED: invalidated,
    READ_SSM_FACTS_BIN: join(dir, "bin", store ? "facts-store.sh" : "facts-none.sh"),
    PATH: `${join(dir, "bin")}:${process.env.PATH}`,
    ...env,
  }
  const clean: Record<string, string> = {}
  for (const [k, v] of Object.entries(merged)) if (v !== undefined) clean[k] = v
  return spawnSync("bash", [SCRIPT, ...args], { cwd: REPO_ROOT, env: clean, encoding: "utf8" })
}

const composed = () => JSON.parse(readFileSync(join(outDir, PROFILE), "utf8"))
const written = () => JSON.parse(readFileSync(storeWritten, "utf8"))

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "publish-manifest-patch-"))
  outDir = join(dir, "profiles")
  slicePath = join(dir, "run", "contracts.json")
  storeFixture = join(dir, "store.json")
  storeWritten = join(dir, "written.json")
  invalidated = join(dir, "invalidated.txt")
  mkdirSync(join(dir, "bin"))
  mkdirSync(outDir)
  mkdirSync(dirname(slicePath))
  writeFileSync(slicePath, JSON.stringify(envelope()))

  stub(join(dir, "bin", "facts-none.sh"), "echo NONE\necho NONE")
  stub(join(dir, "bin", "facts-store.sh"), "echo a-bucket\necho a-distribution")
  // A real enough S3: get-object serves the fixture (or 404s), cp captures the upload.
  stub(
    join(dir, "bin", "aws"),
    `case "$1 $2" in
  "s3api get-object")
    [ -f "\${STORE_FIXTURE}" ] || { echo NoSuchKey >&2; exit 1; }
    cp "\${STORE_FIXTURE}" "\${@: -1}"; exit 0 ;;
  "s3 cp") cp "$3" "\${STORE_WRITTEN}"; exit 0 ;;
  "cloudfront create-invalidation") echo "$*" > "\${INVALIDATED}"; exit 0 ;;
esac
echo "unexpected aws call: $*" >&2; exit 1`,
  )
})

afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("compose: a patch inherits the slices its run did not ship", () => {
  beforeEach(() =>
    writeFileSync(
      join(outDir, PROFILE),
      JSON.stringify(profile("v0.2.0", { "v0.1.0": complete(), "v0.2.0": complete() })),
    ),
  )

  it("bumps the patch of current's lineage and carries the infra slice over", () => {
    const { status, stdout, stderr } = run(["contracts", TARGET, SHA], { PATCH_BASE: "latest" })
    expect(status, stderr).toBe(0)

    const entry = composed().versions["v0.2.1"]
    expect(entry).toBeDefined()
    expect(entry.gitSha).toBe(SHA)
    // Inherited verbatim from v0.2.0 — the run never composed it.
    expect(entry.nodeUrl).toBe(INFRA.nodeUrl)
    expect(entry.paylinkDomain).toBe(INFRA.paylinkDomain)
    // Freshly composed, so it must NOT be the inherited value.
    expect(entry.contracts).toEqual(envelope().contracts)
    expect(stdout).toContain("inherited verbatim from v0.2.0")
    // current does not move on a compose — only finalize or `promote` touches it.
    expect(composed().current).toBe("v0.2.0")
  })

  it("patches an explicit older lineage rather than current's", () => {
    const { status, stderr } = run(["contracts", TARGET, SHA], { PATCH_BASE: "v0.1" })
    expect(status, stderr).toBe(0)
    expect(composed().versions["v0.1.1"]).toBeDefined()
    expect(composed().versions["v0.2.1"]).toBeUndefined()
  })

  it("counts from the highest patch, not the count of them", () => {
    writeFileSync(
      join(outDir, PROFILE),
      JSON.stringify(
        profile("v0.2.0", {
          "v0.2.0": complete(),
          "v0.2.9": complete(),
          "v0.2.10": complete(),
        }),
      ),
    )
    expect(run(["contracts", TARGET, SHA], { PATCH_BASE: "latest" }).status).toBe(0)
    expect(composed().versions["v0.2.11"]).toBeDefined()
  })

  it("ignores an id that is not vx.y.z when picking the patch to build on", () => {
    writeFileSync(
      join(outDir, PROFILE),
      JSON.stringify(
        profile("v0.2.0", { "v0.2.0": complete(), "v0.2.4": complete(), "v5": complete() }),
      ),
    )
    expect(run(["contracts", TARGET, SHA], { PATCH_BASE: "latest" }).status).toBe(0)
    expect(composed().versions["v0.2.5"]).toBeDefined()
  })

  const refused: Array<[string, string, string]> = [
    ["a patch was given where a lineage belongs", "v0.2.0", "two-part version"],
    ["the lineage carries no v prefix", "0.2", "two-part version"],
    ["the lineage has never been published", "v9.9", "no versions under v9.9"],
  ]
  for (const [label, base, message] of refused) {
    it(`refuses when ${label}`, () => {
      const { status, stderr } = run(["contracts", TARGET, SHA], { PATCH_BASE: base })
      expect(status).not.toBe(0)
      expect(stderr).toContain(message)
    })
  }

  it("refuses PATCH_BASE=latest when current is not a vx.y.z version", () => {
    writeFileSync(join(outDir, PROFILE), JSON.stringify(profile("v5", { v5: complete() })))
    const { status, stderr } = run(["contracts", TARGET, SHA], { PATCH_BASE: "latest" })
    expect(status).not.toBe(0)
    expect(stderr).toContain("is not a vx.y.z version to patch")
  })

  it("opens a new minor, inheriting nothing, when PATCH_BASE is unset", () => {
    const { status, stderr } = run(["contracts", TARGET, SHA])
    expect(status, stderr).toBe(0)
    const entry = composed().versions["v0.3.0"]
    expect(entry).toBeDefined()
    expect(entry.nodeUrl).toBeUndefined()
  })

  it("opens v0.1.0 when no vx.y.z version exists yet", () => {
    writeFileSync(join(outDir, PROFILE), JSON.stringify(profile("", { "0.1.0": complete() })))
    const { status, stderr } = run(["contracts", TARGET, SHA])
    expect(status, stderr).toBe(0)
    expect(composed().versions["v0.1.0"]).toBeDefined()
  })
})

describe("promote: current moves only onto a whole entry the store holds", () => {
  const seedStore = (doc: unknown) => writeFileSync(storeFixture, JSON.stringify(doc))

  it("promotes the highest version by default and invalidates the path", () => {
    seedStore(profile("v0.1.0", { "v0.1.0": complete(), "v0.2.0": complete(SHA) }))
    const { status, stdout, stderr } = run(["promote", TARGET], {}, true)

    expect(status, stderr).toBe(0)
    expect(written().current).toBe("v0.2.0")
    expect(stdout).toContain("current v0.1.0 → v0.2.0")
    expect(readFileSync(invalidated, "utf8")).toContain(`/profiles/${PROFILE}`)
  })

  it("promotes an explicitly named older version — the rollback path", () => {
    seedStore(profile("v0.2.0", { "v0.1.0": complete(), "v0.2.0": complete(SHA) }))
    const { status, stderr } = run(["promote", TARGET, "v0.1.0"], {}, true)

    expect(status, stderr).toBe(0)
    expect(written().current).toBe("v0.1.0")
  })

  it("refuses a version the profile does not hold, writing nothing", () => {
    seedStore(profile("v0.1.0", { "v0.1.0": complete() }))
    const { status, stderr } = run(["promote", TARGET, "v9.9.9"], {}, true)

    expect(status).not.toBe(0)
    expect(stderr).toContain("is not in staging-v5")
    expect(existsSync(storeWritten)).toBe(false)
  })

  it("refuses a half-composed version, writing nothing", () => {
    seedStore(profile("v0.1.0", { "v0.1.0": complete(), "v0.2.0": { gitSha: SHA, ...INFRA } }))
    const { status, stderr } = run(["promote", TARGET, "v0.2.0"], {}, true)

    expect(status).not.toBe(0)
    expect(stderr).toContain("missing a layer's slice")
    expect(existsSync(storeWritten)).toBe(false)
  })

  it("is a no-op when current already names the version", () => {
    seedStore(profile("v0.2.0", { "v0.2.0": complete(SHA) }))
    const { status, stdout } = run(["promote", TARGET, "v0.2.0"], {}, true)

    expect(status).toBe(0)
    expect(stdout).toContain("nothing to do")
    expect(existsSync(storeWritten)).toBe(false)
  })

  // The live staging document holds an unprefixed `0.1.0`, and the committed profile uses `v5`.
  it("resolves latest past ids that are not vx.y.z", () => {
    seedStore(
      profile("v0.1.0", {
        "0.1.0": complete(),
        "v0.1.0": complete(),
        "v0.2.0": complete(SHA),
        "v5": complete(),
      }),
    )
    const { status, stderr } = run(["promote", TARGET], {}, true)

    expect(status, stderr).toBe(0)
    expect(written().current).toBe("v0.2.0")
  })

  it("still promotes such an id when it is named explicitly", () => {
    seedStore(profile("v0.1.0", { "v0.1.0": complete(), "v5": complete(SHA) }))
    const { status, stderr } = run(["promote", TARGET, "v5"], {}, true)

    expect(status, stderr).toBe(0)
    expect(written().current).toBe("v5")
  })

  it("says so plainly when no vx.y.z version exists to resolve latest against", () => {
    seedStore(profile("v4", { v4: complete(), v5: complete() }))
    const { status, stderr } = run(["promote", TARGET], {}, true)

    expect(status).not.toBe(0)
    expect(stderr).toContain("no vx.y.z version")
  })

  it("refuses when the store holds no profile at all", () => {
    rmSync(storeFixture, { force: true })
    const { status, stderr } = run(["promote", TARGET], {}, true)

    expect(status).not.toBe(0)
    expect(stderr).toContain("deploy before promoting")
  })
})
