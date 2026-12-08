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
      "packages/tooling/deployctl/bash/lib",
      "packages/tooling/deployctl/src",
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
console.log(JSON.stringify({Parameters: Object.entries(values).map(([key, Value]) => ({Name: input.Path + key, Value}))}))
`)
    chmodSync(join(root, "bin/aws"), 0o755)
    const env = {
      ...process.env,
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
    const build = (nodeUrl: string, card: Record<string, string> = {}) => {
      const built = spawnSync(
        "bash",
        ["packages/tooling/deployctl/bash/web/build_wallet_bundle.sh", "playground/abcdefgh"],
        { cwd: root, env: { ...env, ...card, NODE_URL: nodeUrl, SAVED_NODE: nodeUrl || env.PLYG_V6_NODE_URL }, encoding: "utf8" },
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
    assert.equal(baked.VITE_CARD_ENABLED, undefined)
    assert.equal(baked.VITE_CARD_MODE, undefined)
    const card = build("", {
      PLYG_CARD_ENABLED: "true",
      PLYG_CARD_API_URL: "https://card-api.example.com",
      PLYG_CARD_CONTROL_URL: "https://card-control.example.com",
    })
    assert.equal(card.VITE_CARD_ENABLED, "true")
    assert.equal(card.VITE_CARD_MODE, "sandbox")
    assert.equal(card.VITE_CARD_API_URL, "https://card-api.example.com")
    assert.equal(card.VITE_CARD_CONTROL_URL, "https://card-control.example.com")
    assert.equal(card.VITE_CARD_REGISTRY, "")
    const services = build("", {
      PLYG_CARD_ENABLED: "true",
      PLYG_CARD_MODE: "dev-services",
      PLYG_CARD_API_URL: "https://card-api.example.com",
      PLYG_CARD_CONTROL_URL: "https://card-sim.example.com",
    })
    assert.equal(services.VITE_CARD_MODE, "dev-services")
    assert.equal(services.VITE_CARD_CONTROL_URL, "https://card-sim.example.com")
    const overridden = build("https://other-rollup.example.com")
    assert.equal(overridden.NODE_URL, "https://other-rollup.example.com")
    assert.equal(overridden.VITE_NODE_URL, overridden.NODE_URL)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
