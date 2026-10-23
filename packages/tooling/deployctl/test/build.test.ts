import assert from "node:assert/strict"
import { test } from "node:test"
import {
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { spawnSync } from "node:child_process"

test("the build wrapper separates the active node from the v5 archive and derives installation settings", () => {
  const root = mkdtempSync(join(tmpdir(), "playground-build-"))
  const repository = resolve(import.meta.dirname, "../../../..")
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  try {
    for (const file of [
      ".github/scripts/build-target-wallet.sh",
      ".github/scripts/target-env.sh",
      "packages/tooling/deployctl/src/target.ts",
      "packages/tooling/deployctl/src/cli.ts",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      cpSync(join(repository, file), join(root, file))
    }
    write("package.json", '{"type":"module"}')
    write("packages/contracts/package.json", '{"dependencies":{"@aztec/aztec.js":"v6.0.0"}}')
    write("scripts/passkeys/assert-target.mjs", "")
    write(
      "bin/pnpm",
      `#!${process.execPath}\n(await import("node:fs")).writeFileSync("build-env.json", JSON.stringify(process.env))\n`,
    )
    chmodSync(join(root, "bin/pnpm"), 0o755)
    const env = {
      ...process.env,
      PATH: `${root}/bin:${process.env.PATH}`,
      PLAYGROUND_AWS_ACCOUNT_ID: "123456789012",
      PLAYGROUND_STATE_BUCKET: "playground-state",
      MANIFEST_AZTEC_VERSION: "v6",
      NODE_URL: "https://v6.example.com",
      V5_ARCHIVE_NODE_URL: "https://v5-archive.example.com",
      VITE_NODE_URL: "https://wrong-dev.example.com",
      VITE_PASSKEY_RP_ID: "dev.zk.money",
    }
    const run = (values: NodeJS.ProcessEnv) =>
      spawnSync("bash", [".github/scripts/build-target-wallet.sh", "playground/abcdefgh"], {
        cwd: root,
        env: values,
        encoding: "utf8",
      })
    const built = run(env)
    assert.equal(built.status, 0, built.stderr)
    const baked = JSON.parse(readFileSync(join(root, "build-env.json"), "utf8"))
    assert.equal(baked.VITE_NODE_URL, "https://v6.example.com")
    assert.equal(baked.VITE_V5_ARCHIVE_NODE_URL, "https://v5-archive.example.com")
    assert.equal(baked.VITE_PASSKEY_RP_ID, "abcdefgh.playground.zk.money")
    assert.equal(baked.VITE_CONFIG_EXPECTED_PROFILE_ID, "plyg-abcdefgh-v6")
    assert.equal(baked.VITE_ACCOUNT_SERVICE_TEST_MODE, "true")
    assert.equal(baked.VITE_ADMISSION_GATE, "false")
    assert.notEqual(run({ ...env, V5_ARCHIVE_NODE_URL: "" }).status, 0)
    const tooLong = spawnSync(
      "bash",
      [".github/scripts/build-target-wallet.sh", "playground/abcdefghi"],
      { cwd: root, env, encoding: "utf8" },
    )
    assert.notEqual(tooLong.status, 0)
    assert.match(tooLong.stderr, /Invalid deployment target/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
