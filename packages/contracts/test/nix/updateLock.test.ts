import { spawnSync } from "node:child_process"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const inContainer = fileURLToPath(new URL("../../nix/in-container.sh", import.meta.url))

describe("in-container.sh lock", () => {
  let bin: string
  beforeAll(() => {
    bin = mkdtempSync(join(tmpdir(), "nix-lock-"))
    // `nix eval` answers `missing` with $MISSING until a hash is found, and echoes `found` back as gitDeps.
    writeFileSync(
      join(bin, "nix"),
      `#!/usr/bin/env bash
for ((i = 1; i <= $#; i++)); do [ "\${!i}" != found ] || { j=$((i + 1)); found="\${!j}"; }; done
case " $* " in
  *" lock.aztecToolchainNpmDeps "*) echo sha256-npm ;;
  *" missing "*) [ "$found" != "[]" ] || printf '%s\\n' "$MISSING" ;;
  *) printf '%s\\n' "$found" ;;
esac
`,
    )
    // `nix-build` records its arguments and names a hash.
    writeFileSync(
      join(bin, "nix-build"),
      `#!/usr/bin/env node
require("fs").appendFileSync(process.env.LOG, JSON.stringify(process.argv.slice(2)) + "\\n")
console.log("got:    sha256-AAAA")
`,
    )
    for (const name of ["nix", "nix-build"]) chmodSync(join(bin, name), 0o755)
  })
  afterAll(() => rmSync(bin, { recursive: true, force: true }))

  it("hands Nix a dependency's manifest fields as data, never as source", () => {
    const tag = 'v1"; x = ${builtins.getEnv "NIMBUS_AUTH_TOKEN"}; y = "'
    const entry = {
      gitKey: `github.com/a/b/${tag}`,
      owner: "a",
      repo: "b",
      sparseCheckout: [],
      tag,
    }
    const log = join(bin, "log")
    const result = spawnSync("bash", [inContainer, "lock", '["pkg"]'], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, LOG: log, MISSING: JSON.stringify(entry) },
    })
    expect(result.status, result.stderr).toBe(0)

    const calls = readFileSync(log, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line) as string[])
    for (const args of calls)
      expect(args[args.indexOf("-E") + 1]).not.toContain("NIMBUS_AUTH_TOKEN")
    const probe = calls.find((args) => args.includes("entry"))!
    expect(JSON.parse(probe[probe.indexOf("entry") + 1])).toEqual(entry)
    expect(JSON.parse(result.stdout).gitDeps).toEqual([{ ...entry, hash: "sha256-AAAA" }])
  })
})
