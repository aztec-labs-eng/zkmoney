import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"

import {
  e2eShardKey,
  gitIndexEntries,
  shardMarkerPath,
  uncachedShards,
  workspaceProjectsFromIndex,
} from "./ci-e2e-cache.mjs"
import { ciMatrix } from "../../packages/e2e-harness/src/ci-matrix.mjs"

const projects = [
  {
    name: "@obsidion/ci-sandbox-e2e",
    path: "packages/ci/sandbox-e2e",
    manifest: {
      dependencies: {
        "@obsidion/backend": "workspace:*",
        "@obsidion/sdk": "workspace:*",
        "@obsidion/web-wallet": "workspace:*",
      },
    },
  },
  { name: "@obsidion/backend", path: "packages/backend", manifest: {} },
  { name: "@obsidion/sdk", path: "packages/sdk", manifest: {} },
  { name: "@obsidion/web-wallet", path: "packages/web-wallet", manifest: {} },
  { name: "@obsidion/unrelated", path: "packages/unrelated", manifest: {} },
]
const entries = [
  "pnpm-lock.yaml",
  "docs/README.md",
  "scripts/dev-env/sandbox-up.sh",
  "vendor/oxide",
  "packages/ci/sandbox-e2e/package.json",
  "packages/backend/package.json",
  "packages/backend/Dockerfile.service",
  "packages/backend/docker-compose.yml",
  "packages/backend/src/app.ts",
  "packages/sdk/package.json",
  "packages/sdk/test/sandbox/paylinkSwap.relayer.test.ts",
  "packages/web-wallet/package.json",
  "packages/web-wallet/e2e/bridge/deposit.spec.ts",
  "packages/web-wallet/e2e/payments/paylink.spec.ts",
  "packages/unrelated/package.json",
  "packages/unrelated/src/file.ts",
].map((path, index) => ({
  path,
  mode: path === "vendor/oxide" ? "160000" : "100644",
  oid: `${index + 1}`.padStart(40, "0"),
}))
const ordinary = { name: "ordinary", mode: "ordinary", specs: "" }
const changed = (path) =>
  entries.map((entry) => (entry.path === path ? { ...entry, oid: "f".repeat(40) } : entry))

test("the E2E key covers backend, stack, and suite inputs", () => {
  const key = e2eShardKey(ordinary, projects, entries)
  for (const shard of [...ciMatrix("shared"), ...ciMatrix("canary")]) {
    assert.notEqual(
      e2eShardKey(shard, projects, changed("packages/backend/Dockerfile.service")),
      e2eShardKey(shard, projects, entries),
      shard.name,
    )
  }
  assert.notEqual(
    e2eShardKey(ordinary, projects, changed("packages/backend/docker-compose.yml")),
    key,
  )
  assert.notEqual(e2eShardKey(ordinary, projects, changed("packages/backend/src/app.ts")), key)
  assert.notEqual(
    e2eShardKey(
      ordinary,
      projects,
      changed("packages/sdk/test/sandbox/paylinkSwap.relayer.test.ts"),
    ),
    key,
  )
  assert.equal(
    e2eShardKey(
      { name: "expiry", mode: "expiry", specs: "" },
      projects,
      changed("packages/sdk/test/sandbox/paylinkSwap.relayer.test.ts"),
    ),
    e2eShardKey({ name: "expiry", mode: "expiry", specs: "" }, projects, entries),
  )
  assert.notEqual(
    e2eShardKey(ordinary, projects, changed("packages/web-wallet/e2e/bridge/deposit.spec.ts")),
    key,
  )
  assert.equal(
    e2eShardKey(ordinary, projects, changed("packages/web-wallet/e2e/payments/paylink.spec.ts")),
    key,
  )
  assert.notEqual(
    e2eShardKey(
      { name: "expiry", mode: "expiry", specs: "" },
      projects,
      changed("packages/web-wallet/e2e/payments/paylink.spec.ts"),
    ),
    e2eShardKey({ name: "expiry", mode: "expiry", specs: "" }, projects, entries),
  )
  assert.notEqual(e2eShardKey(ordinary, projects, changed("scripts/dev-env/sandbox-up.sh")), key)
  assert.notEqual(e2eShardKey(ordinary, projects, changed("vendor/oxide")), key)
  assert.notEqual(e2eShardKey(ordinary, projects, changed("pnpm-lock.yaml")), key)
  assert.equal(e2eShardKey(ordinary, projects, changed("docs/README.md")), key)
  assert.equal(e2eShardKey(ordinary, projects, changed("packages/unrelated/src/file.ts")), key)
  assert.notEqual(
    e2eShardKey({ name: "expiry", mode: "expiry", specs: "" }, projects, entries),
    key,
  )
})

test("the workspace inventory includes the E2E owner and excludes the nested mobile workspace", () => {
  const inventory = workspaceProjectsFromIndex(gitIndexEntries(process.cwd()), process.cwd())
  assert.ok(inventory.some(({ name }) => name === "@obsidion/ci-sandbox-e2e"))
  assert.ok(inventory.some(({ name }) => name === "@obsidion/backend"))
  assert.ok(!inventory.some(({ path }) => path.startsWith("packages/mobile/")))
  assert.ok(!inventory.some(({ path }) => path.startsWith("packages/web-wallet-desktop/")))
})

test("only exact, well-formed shard markers remove work from the matrix", () => {
  const root = mkdtempSync(join(tmpdir(), "e2e-cache-"))
  try {
    const shards = [ordinary, { name: "migration", mode: "", specs: "migration/a.spec.ts" }].map(
      (shard) => ({ ...shard, key: e2eShardKey(shard, projects, entries) }),
    )
    const marker = join(root, shardMarkerPath("ordinary"))
    mkdirSync(dirname(marker), { recursive: true })
    writeFileSync(marker, JSON.stringify({ name: "ordinary", key: shards[0].key }))
    assert.deepEqual(
      uncachedShards(shards, root).map(({ name }) => name),
      ["migration"],
    )
    writeFileSync(marker, JSON.stringify({ name: "ordinary", key: "stale-key" }))
    assert.deepEqual(
      uncachedShards(shards, root).map(({ name }) => name),
      ["ordinary", "migration"],
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
