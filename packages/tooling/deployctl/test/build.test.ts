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

test("playground builds and bundle assertions preserve node and browser RPC inputs", () => {
  const root = mkdtempSync(join(tmpdir(), "plyg-build-"))
  const repository = resolve(import.meta.dirname, "../../../..")
  const write = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), content)
  }
  try {
    for (const file of [
      ".github/scripts/build-target-wallet.sh",
      ".github/scripts/target-env.sh",
      ".github/scripts/playground-env.sh",
      ".github/scripts/assert-bundle-baked.sh",
      "packages/tooling/deployctl/src/target.ts",
      "packages/tooling/deployctl/src/cli.ts",
      "packages/tooling/deployctl/src/playground.ts",
    ]) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      cpSync(join(repository, file), join(root, file))
    }
    write("package.json", '{"type":"module"}')
    write("packages/contracts/package.json", '{"dependencies":{"@aztec/aztec.js":"v5.2.0"}}')
    write("scripts/passkeys/assert-target.mjs", "")
    write(
      "bin/pnpm",
      `#!${process.execPath}\n
const fs = await import("node:fs")
fs.writeFileSync("build-env.json", JSON.stringify(process.env))
fs.mkdirSync("packages/web-wallet/dist/assets", { recursive: true })
fs.writeFileSync("packages/web-wallet/dist/assets/bundle.js", JSON.stringify({
  nodeUrl: process.env.VITE_NODE_URL,
  l1RpcUrl: process.env.VITE_L1_RPC_URL,
}))
`,
    )
    chmodSync(join(root, "bin/pnpm"), 0o755)
    write(
      "bin/aws",
      `#!${process.execPath}\n
const args = process.argv.slice(2)
const input = JSON.parse((await import('node:fs')).readFileSync(args[args.indexOf('--cli-input-json') + 1].slice(7), 'utf8'))
const values = { 'common/AZTEC_NODE_URL': process.env.SAVED_NODE, 'common/L1_RPC_URL': 'https://backend.example.com/backend-only-key' }
console.log(JSON.stringify({Parameters: Object.entries(values).map(([key, Value]) => ({Name: input.Path + key, Value}))}))
`,
    )
    chmodSync(join(root, "bin/aws"), 0o755)
    const env = {
      ...process.env,
      PATH: `${root}/bin:${process.env.PATH}`,
      PLYG_AWS_ACCOUNT_ID: "123456789012",
      PLYG_STATE_BUCKET: "plyg-state",
      MANIFEST_AZTEC_VERSION: "v5",
      NODE_URL: "",
      PLYG_V5_NODE_URL: "https://v5.example.com",
      VITE_NODE_URL: "https://wrong-dev.example.com",
      VITE_L1_RPC_URL: "",
      WEB_WALLET_L1_RPC_URL: "",
      VITE_ZKMONEY_API_URL: "/svc/usage",
      VITE_PASSKEY_RP_ID: "dev.zk.money",
    }
    const build = (nodeUrl: string, browserEnv: Partial<typeof env> = {}) => {
      const built = spawnSync(
        "bash",
        [".github/scripts/build-target-wallet.sh", "playground/abcdefgh"],
        {
          cwd: root,
          env: {
            ...env,
            NODE_URL: nodeUrl,
            SAVED_NODE: nodeUrl || env.PLYG_V5_NODE_URL,
            ...browserEnv,
          },
          encoding: "utf8",
        },
      )
      assert.equal(built.status, 0, built.stderr)
      return JSON.parse(readFileSync(join(root, "build-env.json"), "utf8"))
    }
    const baked = build("")
    assert.equal(baked.NODE_URL, "https://v5.example.com")
    assert.equal(baked.VITE_NODE_URL, baked.NODE_URL)
    assert.equal(baked.VITE_L1_RPC_URL, "https://ethereum-sepolia-rpc.publicnode.com")
    assert.equal(baked.WEB_WALLET_L1_RPC_URL, baked.VITE_L1_RPC_URL)
    assert.equal(baked.VITE_PASSKEY_ENVIRONMENT, "playground")
    assert.equal(baked.VITE_PASSKEY_RP_ID, "abcdefgh.plyg.zk.money")
    assert.equal(baked.VITE_CONFIG_EDITOR, "true")
    assert.equal(baked.VITE_ZKMONEY_API_URL, "")
    const overridden = build("https://other-rollup.example.com")
    assert.equal(overridden.NODE_URL, "https://other-rollup.example.com")
    assert.equal(overridden.VITE_NODE_URL, overridden.NODE_URL)

    const browserRpc = "https://browser.example.com/public-key"
    for (const browserEnv of [
      { VITE_L1_RPC_URL: browserRpc },
      { WEB_WALLET_L1_RPC_URL: browserRpc },
      { VITE_L1_RPC_URL: browserRpc, WEB_WALLET_L1_RPC_URL: "https://other-browser.example.com" },
    ]) {
      const configured = build("", browserEnv)
      assert.equal(configured.VITE_L1_RPC_URL, browserRpc)
      assert.equal(configured.WEB_WALLET_L1_RPC_URL, browserRpc)
      assert.ok(!JSON.stringify(configured).includes("backend-only-key"))
    }
    const assertBundle = (rpc: string) =>
      spawnSync("bash", [".github/scripts/assert-bundle-baked.sh", "packages/web-wallet/dist"], {
        cwd: root,
        env: {
          ...env,
          SAVED_NODE: env.PLYG_V5_NODE_URL,
          REQUESTED_TARGET: "playground/abcdefgh",
          WEB_WALLET_L1_RPC_URL: rpc,
          WEB_WALLET_PREDICATE_DISABLED: "true",
        },
        encoding: "utf8",
      })
    const checked = assertBundle(browserRpc)
    assert.equal(checked.status, 0, checked.stderr)
    const wrongRpc = assertBundle("https://wrong-browser.example.com")
    assert.notEqual(wrongRpc.status, 0)
    assert.match(wrongRpc.stdout, /L1 RPC URL missing from bundle/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
