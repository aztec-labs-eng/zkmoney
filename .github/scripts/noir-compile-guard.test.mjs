// Run: node --test .github/scripts/noir-compile-guard.test.mjs
// The guard installs as GitHub Actions does it: a GITHUB_PATH entry in front of the toolchain.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { after, before, test } from "node:test"

const scripts = fileURLToPath(new URL(".", import.meta.url))
let root, guardDir, realDir

before(() => {
  root = mkdtempSync(join(tmpdir(), "noir-compile-guard-"))
  realDir = join(root, "toolchain")
  mkdirSync(realDir)
  for (const tool of ["aztec", "aztec-nargo", "nargo"]) {
    writeFileSync(join(realDir, tool), `#!/usr/bin/env bash\necho "real ${tool} $*"\n`)
    chmodSync(join(realDir, tool), 0o755)
  }
  const githubPath = join(root, "github_path")
  const githubEnv = join(root, "github_env")
  writeFileSync(githubPath, "")
  writeFileSync(githubEnv, "")
  const install = spawnSync("bash", [join(scripts, "install-noir-compile-guard.sh")], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH,
      GITHUB_PATH: githubPath,
      GITHUB_ENV: githubEnv,
      RUNNER_TEMP: root,
    },
  })
  assert.equal(install.status, 0, install.stderr)
  guardDir = readFileSync(githubPath, "utf8").trim()
  assert.equal(readFileSync(githubEnv, "utf8"), `NOIR_COMPILE_GUARD_DIR=${guardDir}\n`)
})
after(() => rmSync(root, { recursive: true, force: true }))

const run = (tool, args, env = {}) =>
  spawnSync(tool, args, {
    encoding: "utf8",
    env: { PATH: `${guardDir}:${realDir}:${process.env.PATH}`, ...env },
  })

for (const [tool, args] of [
  ["aztec", ["compile", "--silence-warnings"]],
  ["aztec", ["test"]],
  ["aztec-nargo", ["compile"]],
  ["nargo", ["--program-dir", "check", "compile"]],
  ["nargo", ["--version", "compile"]],
  ["nargo", ["e"]],
]) {
  test(`fails \`${tool} ${args.join(" ")}\``, () => {
    const result = run(tool, args)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /::error title=Noir compile in CI::/)
    assert.equal(result.stdout, "")
  })
}

for (const [tool, args] of [
  ["aztec", ["start", "--local-network"]],
  ["aztec", ["codegen", "./", "-o", "out"]],
  ["nargo", ["--version"]],
  ["aztec-nargo", ["fmt", "--check"]],
  ["nargo", ["check"]],
]) {
  test(`runs the real \`${tool} ${args.join(" ")}\``, () => {
    const result = run(tool, args)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, `real ${tool} ${args.join(" ")}\n`)
  })
}

test("lets a step compile with NOIR_COMPILE_GUARD=off", () => {
  const result = run("aztec", ["compile"], { NOIR_COMPILE_GUARD: "off" })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout, "real aztec compile\n")
})
