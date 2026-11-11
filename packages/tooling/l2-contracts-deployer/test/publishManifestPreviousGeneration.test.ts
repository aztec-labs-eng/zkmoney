import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SCRIPT = join(REPO_ROOT, "packages/tooling/deployctl/bash/config_profile/snapshot_config_profile.sh")
const dirs: string[] = []

function harness(current: unknown | undefined, previous?: unknown, target = "staging") {
  const dir = mkdtempSync(join(tmpdir(), "profile-previous-generation-"))
  dirs.push(dir)
  const bin = join(dir, "bin")
  const out = join(dir, "out")
  const outputPath = join(dir, "github-output")
  mkdirSync(bin)
  const writeExecutable = (name: string, body: string) => {
    const path = join(bin, name)
    writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(path, 0o755)
  }
  writeExecutable("read-ssm-facts.sh", "echo test-bucket\necho EDIST")
  const currentPath = join(dir, "current.json")
  if (current !== undefined) writeFileSync(currentPath, JSON.stringify(current))
  const previousPath = join(dir, "previous.json")
  if (previous !== undefined) writeFileSync(previousPath, JSON.stringify(previous))
  writeExecutable(
    "aws",
    `key=""
for ((i=1; i<=$#; i++)); do
  if [ "\${!i}" = --key ]; then j=$((i + 1)); key="\${!j}"; fi
done
case "$2:$key" in
  head-object:profiles/v6/current.json)
    ${
      current === undefined ? 'echo "Not Found" >&2; exit 254' : 'echo \'{"ETag":"\\"etag\\""}\''
    } ;;
  get-object:profiles/v6/current.json)
    ${
      current === undefined ? 'echo "NoSuchKey" >&2; exit 254' : `cp "${currentPath}" "\${@: -1}"`
    } ;;
  get-object:profiles/v5/current.json)
    ${
      previous === undefined ? 'echo "NoSuchKey" >&2; exit 254' : `cp "${previousPath}" "\${@: -1}"`
    } ;;
  get-distribution:) echo d111.cloudfront.net ;;
  *) echo "unexpected aws call: $*" >&2; exit 99 ;;
esac`,
  )
  const run = (bootstrap: boolean, noPrevious = false) =>
    spawnSync("bash", [SCRIPT, target], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        READ_SSM_FACTS_BIN: join(bin, "read-ssm-facts.sh"),
        DEPLOY_TARGETS_DIR: join(dir, "targets"),
        MANIFEST_AZTEC_VERSION: "v6",
        MANIFEST_DIR: out,
        GITHUB_OUTPUT: outputPath,
        BOOTSTRAP_GENERATION: String(bootstrap),
        NO_PREVIOUS_GENERATION: String(noPrevious),
      },
    })
  return { run, output: () => readFileSync(outputPath, "utf8") }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("profile previous-generation snapshot", () => {
  it.each(["staging", "playground/migr-a"])(
    "bootstraps %s with no previous generation",
    (target) => {
      const h = harness(undefined, undefined, target)
      const result = h.run(true, true)
      expect(result.status, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({
        currentEtag: "ABSENT",
        previousGenerationProfile: null,
      })
      expect(h.output()).toContain("previous_generation_profile=\n")
    },
  )

  it.each(["staging", "playground/migr-a"])(
    "captures %s's promoted v5 version before an upgrade",
    (target) => {
      const h = harness(undefined, { current: "0.4.0", versions: { "0.4.0": {} } }, target)
      const result = h.run(true)
      expect(result.status, result.stderr).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({
        currentEtag: "ABSENT",
        previousGenerationProfile: "https://d111.cloudfront.net/profiles/v5/0.4.0.json",
      })
    },
  )

  it("stops an upgrade when its preceding generation cannot be read", () => {
    const h = harness(undefined)
    const result = h.run(true)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("no promoted profile at profiles/v5/current.json")
  })

  it("keeps the previous-generation profile on routine deployments", () => {
    const previousUrl = "https://d111.cloudfront.net/profiles/v5/0.4.0.json"
    const h = harness({
      profileId: "staging-v6",
      shared: { previousGenerationProfile: previousUrl },
      current: "0.2.0",
      versions: { "0.2.0": { schemaVersion: "1" } },
    })
    const result = h.run(false)
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      currentEtag: '"etag"',
      previousGenerationProfile: previousUrl,
    })
  })
})
