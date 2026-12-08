import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { readPlaygroundBridgeSnapshot } from "../src/target/playground_bridge_source.ts"
import { resolvePlaygroundBridgeTarget, resolveTarget } from "../src/target/resolve_target.ts"

const ROOT = resolve(import.meta.dirname, "../../../..")
const DEPLOYCTL = "packages/tooling/deployctl"
const URL = "https://global-dev.oxide.dev.zk.money/v6/global-dev/bridges/releases.json"
const NODE = "https://aztec.fixture.invalid"
const RPC = "https://sepolia.fixture.invalid/example-credential"
const API_KEY = "example-node-key"
const PORTAL = `0x${"a".repeat(40)}`
const SUSDS_PORTAL = `0x${"b".repeat(40)}`
const EXTRA_PORTAL = `0x${"c".repeat(40)}`
const NETWORK = { NODE_URL: NODE, ETH_RPC_URL: RPC, PLYG_AZTEC_NODE_API_KEY: API_KEY }

const ENTRY = {
  deploymentType: "oxide-bridge",
  deploymentId: "dep-zkmc",
  chainId: "11155111",
  rollupVersion: "679261766",
  bridges: [
    { key: "susds", bridgeId: "brg-susds-zkmc", portal: SUSDS_PORTAL },
    { key: "dai", bridgeId: "brg-dai-zkmc", portal: PORTAL },
    { key: "usdc", bridgeId: "brg-usdc-example", portal: EXTRA_PORTAL },
  ],
}
const release = (...deployments: unknown[]) => ({ schemaVersion: "5", deployments })
const INPUT = { bridgeManifestUrl: URL, primaryPortal: PORTAL }

function fixture(document = release(ENTRY)) {
  const bytes = `${JSON.stringify(document, null, 4)}\n`
  let releaseAvailable = true
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(url, URL)
    assert.equal(init?.redirect, "error")
    assert.equal(new Headers(init?.headers).has("x-api-key"), false)
    assert(releaseAvailable)
    releaseAvailable = false
    return new Response(bytes)
  }
  return { bytes, fetcher }
}

test("the legacy playground path still resolves the same named settings without a bridge fetch", () => {
  const target = resolveTarget(ROOT, "playground/migr-a", undefined, {
    NODE_URL: NODE,
    OXIDE_MANIFEST_URL: "https://legacy.fixture.invalid/app.json",
    OXIDE_PORTAL: PORTAL,
  })
  assert.deepEqual(
    [
      target.domain,
      target.stateKey,
      target.awsAccountId,
      target.awsRegion,
      target.nodeUrl,
      target.oxide,
    ],
    [
      "migr-a.plyg.zk.money",
      "iac/envs/plyg/deployments/migr-a/terraform.tfstate",
      "537528034684",
      "eu-west-2",
      NODE,
      { manifestUrl: "https://legacy.fixture.invalid/app.json", portal: PORTAL },
    ],
  )
})

test("one eligible release resolves wallet rows, a distinct destination and a verified byte snapshot", async (t) => {
  const { bytes, fetcher } = fixture(
    release(
      { ...ENTRY, deploymentId: "dep-app", deploymentType: "app" },
      { ...ENTRY, deploymentId: "dep-mainnet", chainId: "1" },
      ENTRY,
    ),
  )
  const resolved = await resolvePlaygroundBridgeTarget(
    ROOT,
    "playground/migr-a",
    {
      ...INPUT,
      primaryPortal: `0x${"A".repeat(40)}`,
    },
    {
      ...NETWORK,
      PLYG_AWS_ACCOUNT_ID: "012345678901",
      PLYG_AWS_REGION: "us-east-1",
    },
    fetcher,
  )
  const { source, destination, policy } = resolved.target
  assert.equal(source.profile, "global-dev")
  assert.equal(source.bridgeManifestUrl, URL)
  assert.equal(source.deploymentId, "dep-zkmc")
  assert.equal(source.primaryPortal, PORTAL)
  assert.equal(source.rollupVersion, "679261766")
  assert.deepEqual(source.bridges, [
    { key: "dai", bridgeId: "brg-dai-zkmc", portal: PORTAL },
    { key: "susds", bridgeId: "brg-susds-zkmc", portal: SUSDS_PORTAL },
  ])
  assert.deepEqual(policy, {
    relayer: "shared",
    resolverRequired: true,
    peripheryRecipe: { name: "zk-money", walletBridgeKeys: ["dai", "susds"] },
  })
  assert.equal(destination.awsAccountId, "012345678901")
  assert.equal(destination.awsRegion, "us-east-1")
  assert.equal(destination.scope, "plyg-migr-a")
  assert.equal(destination.stateBucket, "zkmoney-tfstate-dev")
  assert.equal(destination.stateKey, "iac/envs/plyg/deployments/migr-a/terraform.tfstate")
  assert.equal(destination.peripherySsmPrefix, "/obsidion/plyg/deployments/migr-a/periphery/")
  assert.equal(destination.cdnDomain, "cdn.migr-a.plyg.zk.money")
  assert.equal(destination.resolverDomain, "resolver-migr-a.plyg.zk.money")
  assert.doesNotMatch(JSON.stringify(resolved.target), /example-credential|example-node-key/)

  const dir = mkdtempSync(join(tmpdir(), "deployctl-bridge-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const targetFile = join(dir, "plyg-migr-a.json")
  const snapshotFile = join(dir, source.snapshot.file)
  writeFileSync(snapshotFile, resolved.bytes)
  assert.deepEqual(readPlaygroundBridgeSnapshot(targetFile, source.snapshot), Buffer.from(bytes))
  writeFileSync(snapshotFile, JSON.stringify(JSON.parse(bytes)))
  assert.throws(() => readPlaygroundBridgeSnapshot(targetFile, source.snapshot), /SHA-256 mismatch/)
})

test("either selector can disambiguate eligible deployments", async (t) => {
  const other = {
    ...ENTRY,
    deploymentId: "dep-old",
    bridges: ENTRY.bridges.map((row) =>
      row.key === "dai" ? { ...row, portal: `0x${"f".repeat(40)}` } : row,
    ),
  }
  const selectors = [
    ["deployment", { bridgeManifestUrl: URL, deploymentId: "dep-zkmc" }],
    ["DAI Portal", { bridgeManifestUrl: URL, primaryPortal: PORTAL }],
  ] as const
  for (const [name, selection] of selectors) {
    await t.test(name, async () => {
      const { target } = await resolvePlaygroundBridgeTarget(
        ROOT,
        "playground/migr-a",
        { ...selection, relayer: "dedicated" },
        {},
        fixture(release(other, ENTRY)).fetcher,
      )
      assert.equal(target.source.deploymentId, "dep-zkmc")
      assert.equal(target.source.primaryPortal, PORTAL)
      assert.equal(target.policy.relayer, "dedicated")
    })
  }
})

test("the URL must match approval before any network I/O", async () => {
  const unreachable: typeof fetch = async () => assert.fail("An unapproved URL was fetched")
  for (const bridgeManifestUrl of [
    `${URL}?extra=1`,
    URL.replace("/bridges/", "/app/"),
    `http${URL.slice(5)}`,
  ]) {
    await assert.rejects(
      resolvePlaygroundBridgeTarget(
        ROOT,
        "playground/migr-a",
        { ...INPUT, bridgeManifestUrl },
        NETWORK,
        unreachable,
      ),
      /does not match an approved Sepolia Oxide source/,
    )
  }
})

test("release selection fails closed for incompatible or ambiguous bridge rows", async (t) => {
  const cases = [
    ["app-only document", release({ ...ENTRY, deploymentType: "app" }), INPUT, /No eligible/],
    ["wrong schema", { ...release(ENTRY), schemaVersion: "4" }, INPUT, /schema-5/],
    ["non-Sepolia entry", release({ ...ENTRY, chainId: "1" }), INPUT, /No eligible/],
    [
      "missing DAI",
      release({ ...ENTRY, bridges: ENTRY.bridges.slice(0, 1) }),
      INPUT,
      /missing required wallet rows: dai/,
    ],
    [
      "ambiguous deployment",
      release(ENTRY, { ...ENTRY, deploymentId: "dep-other" }),
      INPUT,
      /Select an Oxide deployment/,
    ],
    [
      "sUSDS wallet row is not the primary Portal",
      release(ENTRY),
      { ...INPUT, primaryPortal: SUSDS_PORTAL },
      /Primary Portal must match the DAI wallet row/,
    ],
    [
      "extra bridge is not a wallet Portal",
      release(ENTRY),
      { ...INPUT, primaryPortal: EXTRA_PORTAL },
      /Primary Portal must match the DAI wallet row/,
    ],
    [
      "unknown deployment",
      release(ENTRY),
      { ...INPUT, deploymentId: "dep-missing" },
      /exactly one Oxide deployment/,
    ],
    ["duplicate deployment ID", release(ENTRY, ENTRY), INPUT, /Duplicate Oxide deployment ID/],
    [
      "duplicate Portal",
      release({
        ...ENTRY,
        bridges: [...ENTRY.bridges, { key: "other", bridgeId: "brg-other", portal: PORTAL }],
      }),
      INPUT,
      /Duplicate bridge key, ID, or Portal/,
    ],
  ] as const
  for (const [name, document, input, expected] of cases) {
    await t.test(name, async () => {
      await assert.rejects(
        resolvePlaygroundBridgeTarget(
          ROOT,
          "playground/migr-a",
          input,
          {},
          fixture(document).fetcher,
        ),
        expected,
      )
    })
  }
})

test("v5 source still resolves a legacy playground but cannot consume v6 bridge input", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "deployctl-v5-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  cpSync(join(ROOT, "targets"), join(root, "targets"), { recursive: true })
  const packages = join(root, "packages/contracts")
  mkdirSync(packages, { recursive: true })
  writeFileSync(
    join(packages, "package.json"),
    '{"dependencies":{"@aztec-labs/aztec.js":"v5.0.0"}}',
  )
  assert.equal(resolveTarget(root, "playground/migr-a", undefined, {}).generation, "v5")
  await assert.rejects(
    resolvePlaygroundBridgeTarget(root, "playground/migr-a", INPUT, {}, async () =>
      assert.fail("Bridge resolution must fail before fetching"),
    ),
    /Playground bridge input requires v6 source/,
  )
})

test("the bridge writer requires a run-scoped target distinct from the legacy loader", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "deployctl-bridge-writer-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacyDirectory = join(dir, "legacy")
  const targetPath = join(dir, "run-id", "plyg-migr-a.json")
  const env = {
    ...process.env,
    ...NETWORK,
    MANIFEST_AZTEC_VERSION: "",
    DEPLOY_TARGETS_DIR: legacyDirectory,
  }
  const writer = join(ROOT, DEPLOYCTL, "src/target/write_resolved_target.ts")
  const { bytes } = fixture()
  const preload = `data:text/javascript,${encodeURIComponent(`
    import assert from "node:assert/strict";
    globalThis.fetch = async (url, options) => {
      assert.equal(url, ${JSON.stringify(URL)});
      assert.equal(options.redirect, "error");
      globalThis.fetch = () => assert.fail("Unexpected second fetch");
      return new Response(${JSON.stringify(bytes)});
    };
  `)}`
  const write = (output?: string) =>
    spawnSync(
      process.execPath,
      [
        "--import",
        preload,
        writer,
        "playground/migr-a",
        ...(output ? [output] : []),
        "--bridge-manifest-url",
        URL,
      ],
      { cwd: ROOT, env, encoding: "utf8" },
    )

  assert.match(write().stderr, /requires an explicit run-scoped plyg-<name>.json output/)
  assert.match(write(join(dir, "run-id", "wrong.json")).stderr, /requires an explicit run-scoped/)
  assert.match(
    write(join(legacyDirectory, "plyg-migr-a.json")).stderr,
    /outside the legacy targets directory/,
  )
  assert.match(
    write(join(ROOT, ".deploy-state/targets/plyg-migr-a.json")).stderr,
    /outside the legacy targets directory/,
  )
  const built = write(targetPath)
  assert.equal(built.status, 0, built.stderr)
  const original = readFileSync(targetPath)
  const parsed = JSON.parse(original.toString())
  const legacy = spawnSync(
    "bash",
    ["-c", `source '${DEPLOYCTL}/bash/lib/target_common.sh'; load_target_env playground/migr-a`],
    { cwd: ROOT, env, encoding: "utf8" },
  )
  assert.equal(legacy.status, 0, legacy.stderr)
  const legacyTarget = JSON.parse(readFileSync(join(legacyDirectory, "plyg-migr-a.json"), "utf8"))
  assert.equal(legacyTarget.target, "playground/migr-a")
  assert.deepEqual(readFileSync(targetPath), original)
  assert.deepEqual(
    readPlaygroundBridgeSnapshot(targetPath, parsed.source.snapshot),
    Buffer.from(bytes),
  )
})
