// Run: node --test .github/scripts/publish-manifest.finalize.test.mjs
//
// Compose + finalize against a directory-backed fake of the S3 store: every version is its own
// create-only object under profiles/<generation>/, a promote copies it to current.json and the
// legacy alias, and a re-run of one commit lands on the version it already owns.

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")

const SHA_A = "a".repeat(40)
const SHA_B = "b".repeat(40)
const F32 = (n) => "0x" + n.toString(16).padStart(64, "0")
const PORTAL = "0x92308cE04e2416f20b03e941a14F9238C3603334"

const FAKE_AWS = `#!/usr/bin/env bash
# s3api against \${STORE}: <key> holds the body, <key>.meta its {"ETag","Metadata"}. Invalidations are logged.
set -euo pipefail
if [ "$1" = cloudfront ]; then echo "$*" >> "\${STORE}/.invalidations"; exit 0; fi
op="$2"; shift 2
key="" body="" prefix="" ifmatch="" ifnone="" metadata="" out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --key) key="$2"; shift 2 ;;
    --body) body="$2"; shift 2 ;;
    --prefix) prefix="$2"; shift 2 ;;
    --if-match) ifmatch="$2"; shift 2 ;;
    --if-none-match) ifnone="$2"; shift 2 ;;
    --metadata) metadata="$2"; shift 2 ;;
    --bucket|--content-type|--cache-control|--output) shift 2 ;;
    *) out="$1"; shift ;;
  esac
done
obj="\${STORE}/\${key}"
etag() { printf '"%s"' "$(shasum "$1" | cut -c1-16)"; }
case "\${op}" in
  get-object)
    [ -f "\${obj}" ] || { echo "An error occurred (NoSuchKey) when calling the GetObject operation" >&2; exit 254; }
    cp "\${obj}" "\${out}"; cat "\${obj}.meta" ;;
  head-object)
    [ -f "\${obj}" ] || { echo "An error occurred (404) when calling the HeadObject operation: Not Found" >&2; exit 254; }
    cat "\${obj}.meta" ;;
  list-objects-v2)
    (cd "\${STORE}" && find . -type f ! -name '*.meta' ! -name '.*' | sed 's|^\\./||' | grep "^\${prefix}" || true) |
      jq -R . | jq -s '{Contents: map({Key: .})}' ;;
  put-object)
    if [ "\${ifnone}" = '*' ] && [ -f "\${obj}" ]; then echo "An error occurred (PreconditionFailed)" >&2; exit 254; fi
    if [ -n "\${ifmatch}" ] && { [ ! -f "\${obj}" ] || [ "$(etag "\${obj}")" != "\${ifmatch}" ]; }; then
      echo "An error occurred (PreconditionFailed)" >&2; exit 254; fi
    mkdir -p "$(dirname "\${obj}")"; cp "\${body}" "\${obj}"
    jq -n --arg etag "$(etag "\${obj}")" --arg md "\${metadata}" \\
      '{ETag: $etag, Metadata: ($md | if . == "" then {} else split(",") | map(split("=") | {(.[0]): .[1]}) | add end)}' \\
      > "\${obj}.meta"
    echo "\${op} \${key}" >> "\${STORE}/.ops" ;;
  *) echo "unexpected aws call: \${op} $*" >&2; exit 99 ;;
esac
`

// The validator the script shells out to. The real one has its own suite; here only "does the
// document name its one entry" stands in for it.
const FAKE_PNPM = `#!/usr/bin/env bash
jq -e '.versions[.current]' "\${@: -1}" >/dev/null
`

function harness({ bucket = "test-bucket" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "finalize-"))
  const bin = join(dir, "bin")
  const store = join(dir, "store")
  const scratch = join(dir, "scratch")
  mkdirSync(bin, { recursive: true })
  mkdirSync(store, { recursive: true })
  writeFileSync(join(bin, "aws"), FAKE_AWS)
  writeFileSync(join(bin, "pnpm"), FAKE_PNPM)
  writeFileSync(
    join(bin, "read-ssm-facts.sh"),
    `#!/usr/bin/env bash
if [ "$1" = -o ]; then echo ${bucket}; echo EDIST; else echo https://account.example; echo https://api.example; fi
`,
  )
  for (const f of ["aws", "pnpm", "read-ssm-facts.sh"]) chmodSync(join(bin, f), 0o755)
  return {
    dir,
    bin,
    store,
    scratch,
    outFile: join(scratch, "staging-v5.json"),
    githubOutput: join(dir, "gh-out"),
  }
}

function run(h, args, env = {}) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${h.bin}:${process.env.PATH}`,
      STORE: h.store,
      READ_SSM_FACTS_BIN: join(h.bin, "read-ssm-facts.sh"),
      MANIFEST_AZTEC_VERSION: "v5",
      MANIFEST_DIR: h.scratch,
      NODE_URL: "https://node.example",
      PAYLINK_DOMAIN: "https://paylink.example",
      GITHUB_OUTPUT: h.githubOutput,
      ...env,
    },
  })
}

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"))
const stored = (h, key) => readJson(join(h.store, key))
const storedMeta = (h, key) => readJson(join(h.store, `${key}.meta`))
const invalidations = (h) => {
  const p = join(h.store, ".invalidations")
  return existsSync(p) ? readFileSync(p, "utf8") : ""
}

// Stands in for the contracts action: the slice it merges, on the entry the infra action wrote.
function addContractsSlice(h, ver) {
  const doc = readJson(h.outFile)
  doc.versions[ver] = {
    ...doc.versions[ver],
    oxide: { manifestUrl: "https://manifest.example/staging.v4.json", portal: PORTAL },
    contracts: {
      claimFpc: {
        address: F32(1),
        classId: F32(2),
        meta: { configHash: "h", policyManifest: { v: 1 } },
      },
    },
    vkeys: { zkJwtVkeyHash: F32(3) },
  }
  writeFileSync(h.outFile, JSON.stringify(doc, null, 2))
}

function composeFull(h, sha) {
  const r = run(h, ["infra", "staging", sha])
  assert.equal(r.status, 0, r.stderr)
  const ver = readJson(h.outFile).current
  addContractsSlice(h, ver)
  return ver
}

test("a fresh store: 0.1.0 is composed as a one-entry document naming itself, published create-only, then promoted", () => {
  const h = harness()
  const infra = run(h, ["infra", "staging", SHA_A])
  assert.equal(infra.status, 0, infra.stderr)
  assert.match(infra.stdout, /new version 0\.1\.0/)
  const doc = readJson(h.outFile)
  assert.equal(doc.current, "0.1.0")
  assert.deepEqual(Object.keys(doc.versions), ["0.1.0"])
  assert.equal(doc.versions["0.1.0"].gitSha, SHA_A)
  assert.equal(doc.versions["0.1.0"].nodeUrl, "https://node.example")
  addContractsSlice(h, "0.1.0")

  const publish = run(h, ["finalize", "staging", SHA_A])
  assert.equal(publish.status, 0, publish.stderr)
  assert.match(publish.stdout, /published s3:\/\/test-bucket\/profiles\/v5\/0\.1\.0\.json/)
  assert.equal(readFileSync(h.githubOutput, "utf8"), "version=0.1.0\n")
  assert.deepEqual(storedMeta(h, "profiles/v5/0.1.0.json").Metadata, { gitsha: SHA_A })
  assert.equal(existsSync(join(h.store, "profiles/v5/current.json")), false, "not promoted")
  assert.equal(invalidations(h), "", "an immutable object needs no invalidation")

  const promote = run(h, ["finalize", "staging", SHA_A], { PROMOTE: "true" })
  assert.equal(promote.status, 0, promote.stderr)
  assert.match(promote.stdout, /promoted: current → 0\.1\.0/)
  const version = stored(h, "profiles/v5/0.1.0.json")
  assert.deepEqual(stored(h, "profiles/v5/current.json"), version)
  assert.deepEqual(stored(h, "profiles/staging-v5.json"), version, "legacy alias")
  for (const path of [
    "/profiles/v5/0.1.0.json",
    "/profiles/v5/current.json",
    "/profiles/staging-v5.json",
  ]) {
    assert.match(invalidations(h), new RegExp(path.replace(/\./g, "\\.")))
  }
})

test("the next commit bumps past the highest stored version; a re-run of a commit lands on its own version", () => {
  const h = harness()
  composeFull(h, SHA_A)
  assert.equal(run(h, ["finalize", "staging", SHA_A], { PROMOTE: "true" }).status, 0)

  const h2 = {
    ...h,
    scratch: join(h.dir, "scratch2"),
    outFile: join(h.dir, "scratch2", "staging-v5.json"),
  }
  const ver2 = composeFull(h2, SHA_B)
  assert.equal(ver2, "0.2.0")
  assert.equal(run(h2, ["finalize", "staging", SHA_B]).status, 0)
  assert.deepEqual(
    readdirSync(join(h.store, "profiles/v5"))
      .filter((f) => !f.endsWith(".meta"))
      .sort(),
    ["0.1.0.json", "0.2.0.json", "current.json"],
  )
  assert.equal(
    stored(h, "profiles/v5/current.json").current,
    "0.1.0",
    "an unpromoted publish leaves current alone",
  )

  const h3 = {
    ...h,
    scratch: join(h.dir, "scratch3"),
    outFile: join(h.dir, "scratch3", "staging-v5.json"),
  }
  const rerun = run(h3, ["infra", "staging", SHA_A])
  assert.equal(rerun.status, 0, rerun.stderr)
  assert.match(rerun.stdout, /0\.1\.0 already carries aaaaaaaa, updating in place/)
  assert.equal(readJson(h3.outFile).current, "0.1.0")
  addContractsSlice(h3, "0.1.0")
  const fin = run(h3, ["finalize", "staging", SHA_A])
  assert.equal(fin.status, 0, fin.stderr)
  assert.match(
    invalidations(h),
    /\/profiles\/v5\/0\.1\.0\.json/,
    "an in-place correction is invalidated",
  )
})

test("a version key another publish took is refused, not overwritten", () => {
  const h = harness()
  composeFull(h, SHA_A) // local 0.1.0 for A
  const other = {
    ...h,
    scratch: join(h.dir, "other"),
    outFile: join(h.dir, "other", "staging-v5.json"),
  }
  composeFull(other, SHA_B) // also 0.1.0, allocated against the same empty store
  assert.equal(run(other, ["finalize", "staging", SHA_B]).status, 0)

  const r = run(h, ["finalize", "staging", SHA_A])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /already belongs to gitSha bbbbbbbb, not aaaaaaaa/)
  assert.deepEqual(storedMeta(h, "profiles/v5/0.1.0.json").Metadata, { gitsha: SHA_B })
})

test("a store holding only the legacy document refuses to compose until migrated", () => {
  const h = harness()
  mkdirSync(join(h.store, "profiles"), { recursive: true })
  writeFileSync(join(h.store, "profiles/staging-v5.json"), "{}")
  writeFileSync(join(h.store, "profiles/staging-v5.json.meta"), '{"ETag":"\\"x\\"","Metadata":{}}')
  const r = run(h, ["infra", "staging", SHA_A])
  assert.equal(r.status, 1)
  assert.match(r.stderr, /migrate the store first/)
  assert.equal(existsSync(h.outFile), false)
})

test("promote refuses an entry missing a layer's slice; finalize refuses a multi-version document", () => {
  const h = harness()
  assert.equal(run(h, ["infra", "staging", SHA_A]).status, 0)
  const partial = run(h, ["finalize", "staging", SHA_A], { PROMOTE: "true" })
  assert.equal(partial.status, 1)
  assert.match(partial.stderr, /missing a layer's slice/)

  addContractsSlice(h, "0.1.0")
  const doc = readJson(h.outFile)
  doc.versions["0.0.9"] = doc.versions["0.1.0"]
  writeFileSync(h.outFile, JSON.stringify(doc))
  const multi = run(h, ["finalize", "staging", SHA_A])
  assert.equal(multi.status, 1)
  assert.match(multi.stderr, /must carry 0\.1\.0 as its only entry/)
  assert.equal(existsSync(join(h.store, "profiles")), false, "nothing reached the store")
})

test("with the store disabled the document is composed and finalize persists nothing", () => {
  const h = harness({ bucket: "NONE" })
  composeFull(h, SHA_A)
  const r = run(h, ["finalize", "staging", SHA_A], { PROMOTE: "true" })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /NOT persisted/)
  assert.deepEqual(readdirSync(h.store), [])
})
