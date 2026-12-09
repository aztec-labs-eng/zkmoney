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

test("the build wrapper uses the playground node default or override instead of inherited dev settings", () => {
  const root = mkdtempSync(join(tmpdir(), "plyg-build-"))
  const repository = resolve(import.meta.dirname, "../../../..")
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  try {
    for (const path of [
      "packages/tooling/deployctl/bash/web/build_wallet_bundle.sh",
      "packages/tooling/deployctl/bash/web/assert_bundle_baked.sh",
      "packages/tooling/deployctl/bash/lib",
      "packages/tooling/deployctl/src",
      "targets/playground.json",
    ]) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      cpSync(join(repository, path), join(root, path), { recursive: true })
    }
    write("package.json", '{"type":"module"}')
    write("packages/contracts/package.json", '{"dependencies":{"@aztec-labs/aztec.js":"v6.0.0"}}')
    write("scripts/passkeys/assert-target.mjs", "")
    write(
      "bin/pnpm",
      `#!${process.execPath}\n(await import("node:fs")).writeFileSync("build-env.json", JSON.stringify(process.env))\n`,
    )
    chmodSync(join(root, "bin/pnpm"), 0o755)
    write("bin/aws", `#!${process.execPath}\n
const args = process.argv.slice(2)
const input = JSON.parse((await import('node:fs')).readFileSync(args[args.indexOf('--cli-input-json') + 1].slice(7), 'utf8'))
const values = { 'common/AZTEC_NODE_URL': process.env.SAVED_NODE, 'common/L1_RPC_URL': 'https://backend.example.com/backend-only-key' }
const key = input.Name?.replace(/^\\/obsidion\\/plyg\\/deployments\\/abcdefgh\\//, '')
if (process.env.PLAYGROUND_ACTIVE_PROFILE) process.exit(3)
if (args[0] !== 'ssm' || args[1] !== 'get-parameter') process.exit(2)
if (Object.hasOwn(values, key)) console.log(JSON.stringify({Parameter: {Value: values[key]}}))
else if (['deploy/AZTEC_NODE_API_KEY', 'web-wallet/V5_ARCHIVE_NODE_URL', 'web-wallet/V5_ARCHIVE_NODE_API_KEY'].includes(key)) {
  console.error('An error occurred (ParameterNotFound)')
  process.exit(254)
} else process.exit(2)
`)
    chmodSync(join(root, "bin/aws"), 0o755)
    const env = {
      PATH: `${root}/bin:${process.env.PATH}`,
      PLYG_AWS_ACCOUNT_ID: "123456789012",
      PLYG_STATE_BUCKET: "plyg-state",
      MANIFEST_AZTEC_VERSION: "v6",
      NODE_URL: "",
      PLYG_V6_NODE_URL: "https://v6.example.com",
      V5_ARCHIVE_NODE_URL: "",
      PLYG_V5_ARCHIVE_NODE_URL: "https://v5-archive.example.com",
      VITE_NODE_URL: "https://wrong-dev.example.com",
      VITE_ZKMONEY_API_URL: "/svc/usage",
      VITE_PASSKEY_RP_ID: "dev.zk.money",
    }
    const build = (nodeUrl: string, overrides: Record<string, string> = {}) => {
      const built = spawnSync(
        "bash",
        ["packages/tooling/deployctl/bash/web/build_wallet_bundle.sh", "playground/abcdefgh"],
        { cwd: root, env: { ...env, NODE_URL: nodeUrl, SAVED_NODE: nodeUrl || env.PLYG_V6_NODE_URL, ...overrides }, encoding: "utf8" },
      )
      assert.equal(built.status, 0, built.stderr)
      return JSON.parse(readFileSync(join(root, "build-env.json"), "utf8"))
    }
    const baked = build("")
    assert.equal(baked.NODE_URL, "https://v6.example.com")
    assert.equal(baked.VITE_NODE_URL, baked.NODE_URL)
    assert.equal(baked.VITE_L1_RPC_URL, "https://ethereum-sepolia-rpc.publicnode.com")
    assert.equal(baked.WEB_WALLET_L1_RPC_URL, baked.VITE_L1_RPC_URL)
    assert.equal(baked.VITE_V5_ARCHIVE_NODE_URL, "https://v5-archive.example.com")
    assert.equal(baked.VITE_PASSKEY_RP_ID, "abcdefgh.plyg.zk.money")
    assert.equal(baked.VITE_CONFIG_EDITOR, "true")
    assert.equal(baked.VITE_ZKMONEY_API_URL, "")
    const overridden = build("https://other-rollup.example.com")
    assert.equal(overridden.NODE_URL, "https://other-rollup.example.com")
    assert.equal(overridden.VITE_NODE_URL, overridden.NODE_URL)

    const active = {
      nodeUrl: "https://active-node.example.com",
      l1RpcUrl: "https://active-l1.example.com",
    }
    const profile = join(root, "active.json")
    write("active.json", JSON.stringify({ current: "0.1.0", versions: { "0.1.0": active } }))
    const stale = {
      PLAYGROUND_ACTIVE_PROFILE: profile,
      VITE_L1_RPC_URL: "https://wrong-l1.example.com",
      VITE_NODE_API_KEY: "old-node-key", VITE_V5_ARCHIVE_NODE_API_KEY: "old-archive-key",
    }
    const walletOnly = build("https://wrong-node.example.com", stale)
    assert.equal(walletOnly.VITE_NODE_URL, active.nodeUrl)
    assert.equal(walletOnly.VITE_L1_RPC_URL, active.l1RpcUrl)
    assert.equal(walletOnly.VITE_V5_ARCHIVE_NODE_URL, "")
    assert.equal(walletOnly.VITE_NODE_API_KEY, "")
    assert.equal(walletOnly.VITE_V5_ARCHIVE_NODE_API_KEY, "")
    write("dist/assets/example.js", JSON.stringify(active))
    const checked = spawnSync("bash", ["packages/tooling/deployctl/bash/web/assert_bundle_baked.sh", "dist"], {
      cwd: root, env: { ...env, ...stale, REQUESTED_TARGET: "playground/abcdefgh" }, encoding: "utf8",
    })
    assert.equal(checked.status, 0, checked.stderr)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
