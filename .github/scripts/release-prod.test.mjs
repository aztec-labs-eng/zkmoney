// Run: node --test .github/scripts/release-prod.test.mjs
// Runs release-prod.sh in a clone of a local origin, as the release jobs run it in their checkout.
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, test } from "node:test"

const script = fileURLToPath(new URL("release-prod.sh", import.meta.url))
const roots = []
after(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })))

const gitEnv = (home) => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
})

/**
 * An origin whose main is c0 (no relayer release workflow), c1, c2 (relayer/v4.0.0) and c3
 * (relayer/v4.0.9), with r1 (relayer/v3.2.4) on release/relayer-3.2.x and f1 on feature, both off c1.
 */
function repos() {
  const root = mkdtempSync(join(tmpdir(), "release-prod-"))
  roots.push(root)
  const git = (dir, ...args) =>
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      encoding: "utf8",
      env: gitEnv(root),
    }).trim()
  const seed = join(root, "seed")
  const commit = (message, file) => {
    if (file) {
      mkdirSync(dirname(join(seed, file)), { recursive: true })
      writeFileSync(join(seed, file), "periphery-v[0-9]+\n")
      git(seed, "add", file)
    }
    git(seed, "commit", "-q", "--allow-empty", "-m", message)
    return git(seed, "rev-parse", "HEAD")
  }
  mkdirSync(seed)
  git(seed, "init", "-q", "-b", "main")
  const c0 = commit("c0", ".github/workflows/deploy-prod-release.yml")
  const c1 = commit("c1", ".github/workflows/release-oxide-relayer.yml")
  const c2 = commit("c2")
  git(seed, "tag", "relayer/v4.0.0")
  const c3 = commit("c3")
  git(seed, "tag", "relayer/v4.0.9")
  git(seed, "switch", "-q", "-c", "release/relayer-3.2.x", c1)
  const r1 = commit("r1")
  git(seed, "tag", "relayer/v3.2.4")
  git(seed, "switch", "-q", "-c", "feature", c1)
  const f1 = commit("f1")
  const origin = join(root, "origin.git")
  git(root, "clone", "-q", "--bare", seed, origin)
  const work = join(root, "work")
  git(root, "clone", "-q", origin, work)
  const output = join(root, "github_output")
  const run = (env) => {
    writeFileSync(output, "")
    const result = spawnSync("bash", [script], {
      cwd: work,
      encoding: "utf8",
      env: { ...gitEnv(root), EXPECTED_MAIN_SHA: c3, GITHUB_OUTPUT: output, ...env },
    })
    return { ...result, output: readFileSync(output, "utf8") }
  }
  return { git, origin, run, sha: { c0, c1, c2, c3, r1, f1 } }
}

const { run, sha } = repos()
const relayer = (VERSION, extra) => ({ RELEASE_TYPE: "Relayer", VERSION, ...extra })
const app = (VERSION, extra) => ({ RELEASE_TYPE: "App", VERSION, ...extra })

for (const [name, env, commit] of [
  ["a stable relayer version newer than its line's newest", relayer("4.0.10"), sha.c3],
  ["a relayer release candidate below its line's newest", relayer("4.0.5-rc.1"), sha.c3],
  ["the first relayer version of a new line", relayer("4.1.0"), sha.c3],
  [
    "a relayer fix on its older line's release branch",
    relayer("3.2.5", { COMMIT: sha.r1 }),
    sha.r1,
  ],
  ["an app version at main's tip", app("1.2.0"), sha.c3],
  [
    "an app version from before the relayer release workflow",
    app("1.2.0", { COMMIT: sha.c0 }),
    sha.c0,
  ],
]) {
  test(`validates ${name}`, () => {
    const result = run({ VALIDATE_ONLY: "true", ...env })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.equal(result.output, `commit=${commit}\nperiphery_inputs=\n`)
  })
}

const BAD_RELAYER_VERSION = /::error::Relayer version must be X\.Y\.Z or X\.Y\.Z-rc\.N/
for (const [name, env, error] of [
  ["a relayer version with a prefix", relayer("v4.0.10"), BAD_RELAYER_VERSION],
  ["a relayer version without a patch", relayer("4.0"), BAD_RELAYER_VERSION],
  ["a relayer prerelease other than rc", relayer("4.0.10-beta.1"), BAD_RELAYER_VERSION],
  ["a relayer version with a leading zero", relayer("04.0.10"), BAD_RELAYER_VERSION],
  ["a relayer version that is tagged", relayer("4.0.9"), /Tag relayer\/v4\.0\.9 already exists/],
  [
    "a stable relayer version below its line's newest",
    relayer("4.0.5"),
    /4\.0\.5 is not newer than relayer\/v4\.0\.9/,
  ],
  [
    "a relayer commit on another line's release branch",
    relayer("4.0.10", { COMMIT: sha.r1 }),
    /on neither main nor release\/relayer-4\.0\.x/,
  ],
  [
    "a relayer commit on no release branch",
    relayer("3.2.5", { COMMIT: sha.f1 }),
    /on neither main nor release\/relayer-3\.2\.x/,
  ],
  [
    "a relayer commit from before the relayer release workflow",
    relayer("4.0.10", { COMMIT: sha.c0 }),
    /has no \.github\/workflows\/release-oxide-relayer\.yml/,
  ],
  [
    "a relayer release with periphery inputs",
    relayer("4.0.10", { PERIPHERY_INPUTS: "{}" }),
    /Select Periphery/,
  ],
  ["an app release candidate", app("1.2.0-rc.1"), /version must be bare semver/],
  ["an app commit on a relayer release branch", app("1.2.0", { COMMIT: sha.r1 }), /is not on main/],
]) {
  test(`refuses ${name}`, () => {
    const result = run({ VALIDATE_ONLY: "true", ...env })
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.match(result.stdout, error)
    assert.equal(result.output, "")
  })
}

test("a relayer release pushes only its annotated tag, at the approved commit", () => {
  const { git, origin, run, sha } = repos()
  const refs = () => git(origin, "for-each-ref", "--format=%(refname) %(objecttype)").split("\n")
  const before = refs()
  const result = run(relayer("4.0.10"))
  assert.equal(result.status, 0, result.stdout + result.stderr)
  assert.deepEqual(refs(), [...before, "refs/tags/relayer/v4.0.10 tag"].sort())
  assert.equal(git(origin, "rev-parse", "relayer/v4.0.10^{commit}"), sha.c3)
})
