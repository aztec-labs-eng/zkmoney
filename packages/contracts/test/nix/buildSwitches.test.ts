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
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const repo = fileURLToPath(new URL("../../../../", import.meta.url))
const buildContracts = join(repo, "scripts/build_contracts.sh")
const dockerSh = join(repo, "packages/contracts/nix/docker.sh")

// A bare environment, so the runner's CI flags and a developer's NIMBUS_* never reach the scripts.
const run = (args: string[], cwd: string, env: Record<string, string> = {}) =>
  spawnSync("bash", args, {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env.PATH!, HOME: tmpdir(), ...env },
  })

describe("build_contracts.sh with ENABLE_NIX=1", () => {
  let fixture: string
  const spec = () => join(fixture, "spec.json")

  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(fixture, path)), { recursive: true })
    writeFileSync(join(fixture, path), content)
  }

  // A checkout whose nix/build.sh records the spec and stops the script before codegen.
  beforeAll(() => {
    fixture = mkdtempSync(join(tmpdir(), "build-contracts-"))
    run(["-c", "git init -q"], fixture)
    write(
      "package.json",
      JSON.stringify({ scripts: { "update-versions": "x --newVersion v1.2.3" } }),
    )
    write("scripts/transform-artifact.js", "")
    write(
      "packages/contracts/contracts/app/Nargo.toml",
      '[package]\nname = "app"\ntype = "contract"\n',
    )
    write(
      "packages/contracts/circuits/circuit/Nargo.toml",
      '[package]\nname = "circuit"\ntype = "bin"\n',
    )
    write(
      "vendor/oxide/noir-projects/oxide_token_contract/Nargo.toml",
      '[package]\ntype = "contract"\n',
    )
    write(
      "packages/contracts/nix/build.sh",
      `#!/usr/bin/env bash\nprintf '%s' "$1" >"${spec()}"\nexit 3\n`,
    )
    chmodSync(join(fixture, "packages/contracts/nix/build.sh"), 0o755)
  })
  afterAll(() => rmSync(fixture, { recursive: true, force: true }))

  const build = (env: Record<string, string>) => {
    rmSync(spec(), { force: true })
    return run([buildContracts], fixture, { ENABLE_NIX: "1", ...env })
  }

  it.each(["CI", "GITHUB_ACTIONS"])("refuses when %s is set", (flag) => {
    const result = build({ [flag]: "true" })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain("ENABLE_NIX=1 is for development machines")
    expect(existsSync(spec())).toBe(false)
  })

  it("refuses a VERSION other than the pinned one", () => {
    const result = build({ VERSION: "v9.9.9" })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain("compiles with the pinned Aztec v1.2.3, not VERSION=v9.9.9")
    expect(existsSync(spec())).toBe(false)
  })

  it("hands Nix every contract package with its compile arguments", () => {
    const result = build({ VERSION: "1.2.3" })
    expect(result.status, result.stderr).toBe(3)
    const packages = JSON.parse(readFileSync(spec(), "utf8")) as { dir: string; args: string[] }[]
    expect(packages.sort((a, b) => a.dir.localeCompare(b.dir))).toEqual([
      { dir: "packages/contracts/contracts/app", args: ["--silence-warnings"] },
      {
        dir: "vendor/oxide/noir-projects/oxide_token_contract",
        args: ["--silence-warnings", "--inliner-aggressiveness", "0"],
      },
    ])
  })
})

describe("docker.sh", () => {
  const dockerArgs = (env: Record<string, string> = {}) => {
    const result = run(
      ["-c", '. "$1"; docker() { printf "%s\\n" "$@"; }; nix_container build SPEC', "-", dockerSh],
      repo,
      env,
    )
    expect(result.status, result.stderr).toBe(0)
    return result.stdout.trimEnd().split("\n")
  }
  const volume = (args: string[]) => args.find((arg) => arg.endsWith(":/nix"))
  const passed = (args: string[]) => args.flatMap((arg, i) => (args[i - 1] === "-e" ? [arg] : []))

  const nimbus = {
    NIMBUS_ENDPOINT: "https://nimbus.example",
    NIMBUS_CACHE: "cache",
    NIMBUS_CACHE_PUBLIC_KEY: "cache:key",
    NIMBUS_AUTH_TOKEN: "secret-token",
  }

  it("runs a sandboxed build privileged, without Nimbus", () => {
    const args = dockerArgs()
    expect(args).toContain("--privileged")
    expect(passed(args)).toEqual(["DISABLE_NIX_SANDBOX", "DISABLE_NIMBUS_PUSH"])
  })

  it("gives an unsandboxed build its own store and no privileges", () => {
    const args = dockerArgs({ DISABLE_NIX_SANDBOX: "1" })
    expect(args).not.toContain("--privileged")
    expect(volume(args)).toBe(volume(dockerArgs())!.replace(/:\/nix$/, "-unsandboxed:/nix"))
  })

  it("passes the Nimbus settings by name only", () => {
    const args = dockerArgs(nimbus)
    expect(passed(args)).toEqual(expect.arrayContaining(Object.keys(nimbus)))
    expect(args.join(" ")).not.toContain("secret-token")
  })

  it("passes no Nimbus settings when NIMBUS_CACHE is empty", () => {
    const args = dockerArgs({ ...nimbus, NIMBUS_CACHE: "" })
    expect(passed(args).filter((name) => name.startsWith("NIMBUS_"))).toEqual([])
  })
})
