import assert from "node:assert/strict"
import { test } from "node:test"
import { Network } from "../../dist/constants/index.js"
import {
  extractPinnedOxideEnvTuple,
  manifestBridges,
  manifestDeployment,
  manifestTuple,
  migrationSources,
  oxideManifestDeployments,
  oxideManifestEntries,
  pinnedEntryPolicy,
  pinnedOxideDeployment,
  retiredRollupSources,
  selectDeployment,
  sipaGenerations,
} from "../../dist/oxide/index.js"

// A schema 5 file whose later deployment keeps a bridge: dep-v7 raises the DAI cap with a new DAI portal and keeps the
// sUSDS bridge of dep-v6, so the sUSDS portal is listed under both. The two deployments' own fields differ: their
// label, gitSha, timestamps, revisions, and the swap feature that binds each one's DAI bridge. dep-v8 moves to a new
// rollup.
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const DAI_V6 = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const DAI_V7 = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const DAI_V8 = "0x4E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x3E6142c98D83c8D14b09668d90583E940A646458"
const ROLLUP = "2934756905"
const l1 = (byte) => `0x${byte.repeat(20)}`
const l2 = (byte) => `0x${byte.repeat(32)}`

const bridge = (key, token, portal, byte) => ({
  key,
  bridgeId: `brg-${key}-${byte}`,
  deployedAtBlock: "21000000",
  token,
  underlying: token,
  portal,
  l2Token: l2(byte),
  plainWithdrawalExecutor: l1(byte),
  depositSubsidy: `0x${byte.repeat(19)}d1`,
})

const swapOf = (dai) => ({
  "fea-swap": { project: "swap", bridges: { in: dai }, contracts: { swapEscrowFactory: l1("5a") } },
})

const deployment = (label, deployedAt, bridges, fields = {}) => ({
  label,
  gitSha: "c92f24e54e11222d5255e653d673851122cbbf04",
  deployedAt,
  updatedAt: deployedAt,
  chainId: "1",
  rollupVersion: ROLLUP,
  enclaveUrl: "https://enclave.example/rpc",
  nameRegistry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
  accountFactory: l1("af"),
  namePortal: l1("5e"),
  resolverGatewayUrl: "https://resolver.example/{sender}/{data}.json",
  resolverOperator: l1("e0"),
  l2Broadcaster: l2("08"),
  forwardingTable: l1("fb"),
  sipaFactory: l1("5f"),
  feeToken: DAI,
  bridges,
  ...fields,
})

const V6 = deployment(
  "dep-v6",
  "2026-10-26T14:17:20.299Z",
  [bridge("dai", DAI, DAI_V6, "a1"), bridge("susds", SUSDS, SUSDS_PORTAL, "c3")],
  {
    updatedAt: "2026-11-12T17:50:23.683Z",
    revisions: [
      { updatedAt: "2026-11-01T00:00:00.000Z", gitSha: "0".repeat(40), sipaFactory: l1("4f") },
    ],
    features: swapOf("brg-dai-a1"),
  },
)
const V7 = deployment(
  "dep-v7",
  "2026-11-20T09:00:00.000Z",
  [bridge("dai", DAI, DAI_V7, "b2"), bridge("susds", SUSDS, SUSDS_PORTAL, "c3")],
  { gitSha: "d".repeat(40), features: swapOf("brg-dai-b2") },
)
const V8 = deployment("dep-v8", "2026-12-01T09:00:00.000Z", [bridge("dai", DAI, DAI_V8, "e4")], {
  rollupVersion: "7",
})

// dep-v7 republished in place: a new SIPA set, table and enclave URL, and a new bridge record for the kept sUSDS Portal,
// with its own ID and executor, that writes the L2 token in upper case.
const V7_REPUBLISHED = {
  ...V7,
  updatedAt: "2026-11-28T09:00:00.000Z",
  sipaFactory: l1("6f"),
  forwardingTable: l1("fc"),
  enclaveUrl: "https://enclave.example/v2/rpc",
  bridges: [
    V7.bridges[0],
    {
      ...V7.bridges[1],
      bridgeId: "brg-susds-r2",
      plainWithdrawalExecutor: l1("e7"),
      l2Token: l2("C3"),
    },
  ],
  revisions: [
    {
      updatedAt: V7.updatedAt,
      gitSha: V7.gitSha,
      sipaFactory: l1("5f"),
      forwardingTable: l1("fb"),
    },
  ],
}

const manifest = (...deployments) => ({
  schemaVersion: "5",
  deployments: structuredClone(deployments),
})
const portals = (items) => items.map((item) => item.portal)
const factories = (tuple) => sipaGenerations(tuple).map((generation) => generation.sipaFactory)

test("every reader accepts a bridge kept across two deployments, for every pin, under each network's policy", () => {
  const kept = manifest(V6, V7)
  const cases = [
    [DAI_V6, "dep-v6"],
    [SUSDS_PORTAL, "dep-v7"],
    [DAI_V7, "dep-v7"],
  ]
  for (const network of [Network.SANDBOX, Network.MAINNET]) {
    for (const [portal, label] of cases) {
      const pin = { portal, network }
      assert.equal(manifestTuple(kept, pin).version, label, `${network} ${portal}`)
      assert.equal(manifestDeployment(kept, pin).deployment.label, label)
      assert.equal(
        extractPinnedOxideEnvTuple(kept, pin, pinnedEntryPolicy(pin)).tuple.portal,
        portal,
      )
      assert.equal(selectDeployment(kept, pin).label, label)
    }
    const policy = pinnedEntryPolicy({ network })
    assert.deepEqual(
      oxideManifestDeployments(kept, policy).map((d) => [d.label, portals(d.bridges)]),
      [
        ["dep-v6", [DAI_V6, SUSDS_PORTAL]],
        ["dep-v7", [DAI_V7, SUSDS_PORTAL]],
      ],
    )
  }
})

test("a kept portal pins the latest deployment that lists it, whatever the document order", () => {
  for (const kept of [manifest(V6, V7), manifest(V7, V6)]) {
    const { deployment, pinned } = pinnedOxideDeployment(kept, { portal: SUSDS_PORTAL })
    assert.equal(deployment.label, "dep-v7")
    assert.deepEqual(portals(deployment.bridges), [DAI_V7, SUSDS_PORTAL])
    assert.equal(pinned.portal, SUSDS_PORTAL)
    assert.equal(extractPinnedOxideEnvTuple(kept, { portal: SUSDS_PORTAL }).tuple.version, "dep-v7")
  }
})

test("a pinned kept bridge keeps the SIPA sets and the first day of the deployments that listed it before", () => {
  for (const [later, sets] of [
    [V7, [l1("5f"), l1("4f")]],
    [V7_REPUBLISHED, [l1("6f"), l1("5f"), l1("4f")]],
  ]) {
    for (const kept of [manifest(V6, later), manifest(later, V6)]) {
      for (const network of [Network.SANDBOX, Network.MAINNET]) {
        const pin = { portal: SUSDS_PORTAL, network }
        for (const tuple of [
          manifestTuple(kept, pin),
          manifestDeployment(kept, pin).pinned.tuple,
          extractPinnedOxideEnvTuple(kept, pin).tuple,
        ]) {
          assert.equal(tuple.version, "dep-v7")
          assert.equal(tuple.deployedAt, V6.deployedAt)
          assert.deepEqual(factories(tuple), sets)
          assert.ok(tuple.priorSipaGenerations.every(Object.isFrozen))
        }
      }
      const other = manifestTuple(kept, { portal: DAI_V7, network: Network.SANDBOX })
      assert.equal(other.deployedAt, V7.deployedAt)
      assert.deepEqual(
        factories(other),
        factories(manifestTuple(manifest(later), { portal: DAI_V7, network: Network.SANDBOX })),
      )
    }
  }
})

test("a kept bridge's listings may differ in what a republish of a deployment changes, and it reads the latest", () => {
  const kept = manifest(V6, V7_REPUBLISHED)
  const tuple = manifestTuple(kept, { portal: SUSDS_PORTAL, network: Network.MAINNET })
  assert.equal(tuple.forwardingTable, l1("fc"))
  assert.equal(tuple.enclaveUrl, "https://enclave.example/v2/rpc")
  assert.equal(tuple.plainWithdrawalExecutor, l1("e7"))
  assert.equal(tuple.bridgeId, "brg-susds-r2")
  assert.equal(
    manifestTuple(kept, { portal: DAI_V6, network: Network.MAINNET }).forwardingTable,
    l1("fb"),
  )
})

test("the per-portal reads list a kept portal once, from its latest deployment", () => {
  const kept = manifest(V6, V7, V8)
  assert.deepEqual(
    oxideManifestEntries(kept).map((entry) => [entry.label, entry.portal]),
    [
      ["dep-v6", DAI_V6],
      ["dep-v7", DAI_V7],
      ["dep-v7", SUSDS_PORTAL],
      ["dep-v8", DAI_V8],
    ],
  )
  assert.deepEqual(portals(manifestBridges(kept)), [DAI_V6, DAI_V7, SUSDS_PORTAL, DAI_V8])
  const pinned = manifestTuple(kept, { portal: DAI_V8, network: Network.SANDBOX })
  const sources = new Set([DAI_V6, DAI_V7, SUSDS_PORTAL].map((p) => p.toLowerCase()))
  assert.deepEqual(portals(migrationSources(kept, pinned, sources)), [DAI_V6, DAI_V7, SUSDS_PORTAL])
  assert.deepEqual(portals(retiredRollupSources(kept, pinned)), [DAI_V6, DAI_V7, SUSDS_PORTAL])
})

test("the reader still rejects a repeated portal or label that is not a kept bridge, and a kept bridge's listings that disagree", () => {
  const schema4 = {
    schemaVersion: "4",
    deployments: [
      { label: "v1", portal: DAI_V6 },
      { label: "v2", portal: DAI_V6.toLowerCase() },
    ],
  }
  const oneDeployment = manifest(V6)
  oneDeployment.deployments[0].bridges[1].portal = DAI_V6.toLowerCase()
  const oneLabel = manifest(V6, { ...V7, label: "dep-v6" })
  const otherToken = manifest(V6, V7)
  otherToken.deployments[1].bridges[1].l2Token = l2("d4")
  const otherRollup = manifest(V6, { ...V7, rollupVersion: "7" })
  const otherAsset = manifest(V6, V7)
  otherAsset.deployments[1].bridges[1].token = l1("dd")
  const cases = [
    [schema4, /deployments\[0\] and deployments\[1\] share portal/],
    [
      oneDeployment,
      /deployments\[0\]\.bridges\[0\] and deployments\[0\]\.bridges\[1\] share portal/,
    ],
    [oneLabel, /share label dep-v6/],
    [otherToken, /deployments\[0\] and deployments\[1\] list portal \S+ with different l2Token/],
    [
      otherRollup,
      /deployments\[0\] and deployments\[1\] list portal \S+ with different rollupVersion/,
    ],
    [otherAsset, /deployments\[0\] and deployments\[1\] list portal \S+ with different token/],
  ]
  for (const [doc, message] of cases) {
    assert.throws(() => oxideManifestEntries(doc), message)
    assert.throws(() => pinnedOxideDeployment(doc, { portal: DAI_V6 }), message)
  }
})
