import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { afterEach, describe, expect, it } from "vitest"

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..")
const SCRIPT = join(REPO_ROOT, ".github/scripts/publish-manifest.sh")
const PROFILE = (
  generation: string,
  current: string,
  previousGenerationProfile: unknown = null,
) => ({
  profileId: `staging-${generation}`,
  shared: { previousGenerationProfile },
  current,
  versions: { [current]: { schemaVersion: "1" } },
})

const dirs: string[] = []

function harness(current: unknown | undefined, previous: unknown | undefined) {
  const dir = mkdtempSync(join(tmpdir(), "profile-lineage-"))
  dirs.push(dir)
  const bin = join(dir, "bin")
  const out = join(dir, "out")
  mkdirSync(bin)
  const writeExecutable = (name: string, body: string) => {
    const path = join(bin, name)
    writeFileSync(path, `#!/usr/bin/env bash\n${body}\n`)
    chmodSync(path, 0o755)
  }
  writeExecutable("read-ssm-facts.sh", "echo test-bucket\necho EDIST")
  const currentPath = join(dir, "current.json")
  const previousPath = join(dir, "previous.json")
  if (current !== undefined) writeFileSync(currentPath, JSON.stringify(current))
  if (previous !== undefined) writeFileSync(previousPath, JSON.stringify(previous))
  writeExecutable(
    "aws",
    `key=""
for ((i=1; i<=$#; i++)); do
  if [ "\${!i}" = --key ]; then j=$((i + 1)); key="\${!j}"; fi
done
if [ "$1 $2" = "cloudfront get-distribution" ]; then echo d111.cloudfront.net; exit 0; fi
case "$2:$key" in
  head-object:profiles/v6/current.json)
    ${
      current === undefined ? 'echo "Not Found" >&2; exit 254' : 'echo \'{"ETag":"\\"etag\\""}\''
    } ;;
	  head-object:profiles/v0/current.json) echo "Not Found" >&2; exit 254 ;;
  get-object:profiles/v6/current.json)
    ${
      current === undefined ? 'echo "NoSuchKey" >&2; exit 254' : `cp "${currentPath}" "\${@: -1}"`
    } ;;
  get-object:profiles/v5/current.json)
    ${
      previous === undefined ? 'echo "NoSuchKey" >&2; exit 254' : `cp "${previousPath}" "\${@: -1}"`
    } ;;
  *) echo "unexpected aws call: $*" >&2; exit 99 ;;
esac`,
  )
  const run = (bootstrap: boolean, generation = "v6") =>
    spawnSync("bash", [SCRIPT, "snapshot-current", "staging"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        READ_SSM_FACTS_BIN: join(bin, "read-ssm-facts.sh"),
        MANIFEST_AZTEC_VERSION: generation,
        MANIFEST_DIR: out,
        BOOTSTRAP_GENERATION: String(bootstrap),
      },
    })
  return { out, run }
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe("profile lineage snapshot", () => {
  it("hands lineage to infra-only and contracts-only composition", () => {
    const workflow = readFileSync(
      join(REPO_ROOT, ".github/workflows/deploy-new-version.yml"),
      "utf8",
    )
    const deployctl = readFileSync(join(REPO_ROOT, "scripts/deployctl"), "utf8")
    const snapshot = workflow.slice(
      workflow.indexOf("- name: Snapshot current profile pointer"),
      workflow.indexOf("- uses: hashicorp/setup-terraform"),
    )

    expect(snapshot).toContain("if: inputs.infra || inputs.contracts")
    expect(snapshot).toContain(
      "path: .deploy-state/profiles/${{ inputs.target }}-${{ vars.MANIFEST_AZTEC_VERSION }}.lineage.json",
    )
    expect(workflow.match(/name: profile-lineage/g)).toHaveLength(2)
    expect(deployctl).toContain("if [ ${#publish_layers[@]} -gt 0 ]; then")
  })

  it("freezes v5 current into both references on the v6 bootstrap", () => {
    const h = harness(undefined, PROFILE("v5", "0.4.0"))
    const result = h.run(true)
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(h.out, "staging-v6.lineage.json"), "utf8"))).toEqual({
      previousGenerationProfile: {
        profileUrl: "https://d111.cloudfront.net/profiles/v5/0.4.0.json",
        expectedProfileId: "staging-v5",
        expectedVersion: "0.4.0",
      },
      predecessorProfile: {
        profileUrl: "https://d111.cloudfront.net/profiles/v5/0.4.0.json",
        expectedProfileId: "staging-v5",
        expectedVersion: "0.4.0",
      },
    })
  })

  it("keeps the generation anchor and freezes current as the next predecessor", () => {
    const anchor = {
      profileUrl: "https://d111.cloudfront.net/profiles/v5/0.4.0.json",
      expectedProfileId: "staging-v5",
      expectedVersion: "0.4.0",
    }
    const h = harness(PROFILE("v6", "0.2.0", anchor), undefined)
    const result = h.run(false)
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(h.out, "staging-v6.lineage.json"), "utf8"))).toEqual({
      previousGenerationProfile: anchor,
      predecessorProfile: {
        profileUrl: "https://d111.cloudfront.net/profiles/v6/0.2.0.json",
        expectedProfileId: "staging-v6",
        expectedVersion: "0.2.0",
      },
    })
  })

  it("requires bootstrap when the generation has no current profile", () => {
    const h = harness(undefined, PROFILE("v5", "0.4.0"))
    const result = h.run(false)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("use --bootstrap-generation")
  })

  it("starts v0 with null lineage", () => {
    const h = harness(undefined, undefined)
    const result = h.run(true, "v0")
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(h.out, "staging-v0.lineage.json"), "utf8"))).toEqual({
      previousGenerationProfile: null,
      predecessorProfile: null,
    })
  })
})
