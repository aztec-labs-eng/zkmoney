import assert from "node:assert/strict"
import { test } from "node:test"
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "../../dist/constants/index.js"
import { loadOxideManifestTuple } from "../../dist/oxide/index.js"

const MANIFEST_URL = "https://oxide.example/manifest.json"
const GIT_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const RAW_ENTRY_POINT = "0x00000000000000000000000000000000000000e7"

function manifest(overrides = {}) {
  return {
    schemaVersion: "4",
    deployments: [
      {
        schemaVersion: "1",
        label: "v1",
        gitSha: GIT_SHA,
        deployedAt: "2026-07-13T20:24:20.754Z",
        updatedAt: "2026-07-13T20:24:20.754Z",
        portal: PORTAL,
        token: "0x6440f144b7e50D6a8439336510312d2F54beB01D",
        nameRegistry: "0xee17cff830cd8344d3908c2e07f1a57d9605efb6",
        accountFactory: "0x00000000000000000000000000000000000000a2",
        entryPoint: RAW_ENTRY_POINT,
        ensDomain: "oxidestaging.eth",
        resolverGatewayUrl: "https://resolver.example/{sender}/{data}.json",
        plainWithdrawalExecutor: "0x55021D52991974d60cdee55CB009C1b9d36c515A",
        l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
        l2Broadcaster: "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
        enclaveUrl: "https://enclave.example/rpc",
        rollupVersion: "2934756905",
        chainId: "1",
        ...overrides,
      },
    ],
  }
}

function jsonFetch(body, status = 200) {
  return async () => ({ ok: status >= 200 && status < 300, status, json: async () => body })
}

test("loadOxideManifestTuple returns the manifest values unchanged off mainnet", async () => {
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(manifest()),
  })

  assert.equal(tuple.ensDomain, "oxidestaging.eth")
  assert.equal(tuple.entryPoint, RAW_ENTRY_POINT)
})

test("loadOxideManifestTuple reads the deployment's Sky escrow factory", async () => {
  const factory = "0x00000000000000000000000000000000000000f5"
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(manifest({ skyEscrowFactory: factory })),
  })

  assert.equal(tuple.skyEscrowFactory, factory)
})

test("loadOxideManifestTuple reads the deployment's bridge escrow factories", async () => {
  const across = "0x00000000000000000000000000000000000000a1"
  const cctp = "0x00000000000000000000000000000000000000c1"
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(
      manifest({ acrossBridgeEscrowFactory: across, cctpBridgeEscrowFactory: cctp }),
    ),
  })

  assert.equal(tuple.acrossBridgeEscrowFactory, across)
  assert.equal(tuple.cctpBridgeEscrowFactory, cctp)
})

test("loadOxideManifestTuple gates and overlays the pinned mainnet entry", async () => {
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.MAINNET,
    expectedGitSha: GIT_SHA,
    fetchImpl: jsonFetch(manifest({ entryPoint: undefined, ensDomain: undefined })),
  })

  assert.equal(tuple.entryPoint, MAINNET_ENTRY_POINT)
  assert.equal(tuple.ensDomain, MAINNET_ENS_DOMAIN)
  assert.equal(tuple.portal, PORTAL)
  assert.equal(Object.isFrozen(tuple), true)
})

test("loadOxideManifestTuple accepts mainnet git SHA drift or an absent SHA", async () => {
  for (const gitSha of [GIT_SHA, undefined]) {
    const tuple = await loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network: Network.MAINNET,
      expectedGitSha: "0".repeat(40),
      fetchImpl: jsonFetch(manifest({ gitSha })),
    })

    assert.equal(tuple.gitSha, gitSha ?? "")
    assert.equal(tuple.portal, PORTAL)
  }
})

test("loadOxideManifestTuple reports the URL and status for an HTTP failure", async () => {
  await assert.rejects(
    loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network: Network.TESTNET,
      fetchImpl: jsonFetch({}, 503),
    }),
    /HTTP 503 \(https:\/\/oxide\.example\/manifest\.json\)/,
  )
})

/** A schema v5 app deployment: the shared fields once, each bridge's own under `bridges`. */
function manifestV5(bridges) {
  const { deployments } = manifest({ forwardingTable: FORWARDING_TABLE, feeToken: DAI })
  const shared = Object.fromEntries(
    Object.entries(deployments[0]).filter(([key]) => !["portal", "token", "l2Token"].includes(key)),
  )
  return { schemaVersion: "5", deployments: [{ ...shared, bridges }] }
}

const FORWARDING_TABLE = "0x00000000000000000000000000000000000000fb"
const DAI = "0x6440f144b7e50D6a8439336510312d2F54beB01D"
const SUSDS_PORTAL = "0x00000000000000000000000000000000000005d5"

test("loadOxideManifestTuple reads a schema v5 bridge with its deployment's fields", async () => {
  const fetchImpl = jsonFetch(
    manifestV5([
      {
        key: "dai",
        portal: PORTAL,
        token: DAI,
        l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
      },
      {
        key: "susds",
        portal: SUSDS_PORTAL,
        token: "0x00000000000000000000000000000000000005d0",
        l2Token: "0x00000000000000000000000000000000000000000000000000000000000005d1",
      },
    ]),
  )
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl,
  })

  assert.equal(tuple.portal, PORTAL)
  assert.equal(tuple.token, DAI)
  assert.equal(tuple.forwardingTable, FORWARDING_TABLE)
  assert.equal(tuple.feeToken, DAI)
  assert.equal(tuple.version, "v1")
})

test("loadOxideManifestTuple rejects a schema v5 deployment without bridges", async () => {
  await assert.rejects(
    loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network: Network.TESTNET,
      fetchImpl: jsonFetch(manifestV5([])),
    }),
    /lists no bridges/,
  )
})

const SWAP_FACTORY = "0x00000000000000000000000000000000000005f1"

/** A schema v5 deployment with a DAI and an sUSDS bridge and the given features. */
function manifestV5WithFeatures(features, daiBridge = {}) {
  const manifest = manifestV5([
    {
      key: "dai",
      bridgeId: "brg-dai-v6",
      portal: PORTAL,
      token: DAI,
      l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
      ...daiBridge,
    },
    {
      key: "susds",
      bridgeId: "brg-susds-v6",
      portal: SUSDS_PORTAL,
      token: "0x00000000000000000000000000000000000005d0",
      l2Token: "0x00000000000000000000000000000000000000000000000000000000000005d1",
    },
  ])
  manifest.deployments[0].features = features
  return manifest
}

function swapFeature(bridge, factory = SWAP_FACTORY) {
  return {
    project: "swap",
    bridges: { dai: bridge },
    contracts: { swapEscrowFactory: factory },
    variables: {},
  }
}

async function tupleFor(manifest, portal = PORTAL) {
  return loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(manifest),
  })
}

test("loadOxideManifestTuple reads the swap escrow factory of the swap feature that binds the bridge", async () => {
  const manifest = manifestV5WithFeatures({ "fea-swap-v6": swapFeature("brg-dai-v6") })

  assert.equal((await tupleFor(manifest)).swapEscrowFactoryV2, SWAP_FACTORY)
  assert.equal((await tupleFor(manifest, SUSDS_PORTAL)).swapEscrowFactoryV2, undefined)
})

test("loadOxideManifestTuple keeps the swap escrow factory that a bridge names itself", async () => {
  const own = "0x00000000000000000000000000000000000005f2"
  const manifest = manifestV5WithFeatures({}, { swapEscrowFactoryV2: own })

  assert.equal((await tupleFor(manifest)).swapEscrowFactoryV2, own)
})

test("loadOxideManifestTuple rejects two swap features for one bridge", async () => {
  const manifest = manifestV5WithFeatures({
    "fea-swap-a": swapFeature("brg-dai-v6"),
    "fea-swap-b": swapFeature("brg-dai-v6", "0x00000000000000000000000000000000000005f3"),
  })

  await assert.rejects(tupleFor(manifest), /more than one swap feature \(fea-swap-a, fea-swap-b\)/)
})

const ACROSS_FACTORY = "0x00000000000000000000000000000000000005a1"
const CCTP_FACTORY = "0x00000000000000000000000000000000000005c1"

function bridgeFeature(project, contract, bridge, factory) {
  return { project, bridges: { dai: bridge }, contracts: { [contract]: factory }, variables: {} }
}

test("loadOxideManifestTuple reads the Across and CCTP factories of the features that bind the bridge", async () => {
  const manifest = manifestV5WithFeatures({
    "fea-across-v6": bridgeFeature(
      "across",
      "acrossBridgeEscrowFactory",
      "brg-dai-v6",
      ACROSS_FACTORY,
    ),
    "fea-cctp-v6": bridgeFeature("cctp", "cctpBridgeEscrowFactory", "brg-dai-v6", CCTP_FACTORY),
  })

  const dai = await tupleFor(manifest)
  assert.equal(dai.acrossBridgeEscrowFactory, ACROSS_FACTORY)
  assert.equal(dai.cctpBridgeEscrowFactory, CCTP_FACTORY)
  const susds = await tupleFor(manifest, SUSDS_PORTAL)
  assert.equal(susds.acrossBridgeEscrowFactory, undefined)
  assert.equal(susds.cctpBridgeEscrowFactory, undefined)
})

test("loadOxideManifestTuple keeps the Across and CCTP escrow factories that a bridge names itself", async () => {
  const across = "0x00000000000000000000000000000000000005a2"
  const cctp = "0x00000000000000000000000000000000000005c2"
  const bare = manifestV5WithFeatures(undefined, {
    acrossBridgeEscrowFactory: across,
    cctpBridgeEscrowFactory: cctp,
  })
  delete bare.deployments[0].features

  const tuple = await tupleFor(bare)
  assert.equal(tuple.acrossBridgeEscrowFactory, across)
  assert.equal(tuple.cctpBridgeEscrowFactory, cctp)

  const withFeatures = manifestV5WithFeatures(
    {
      "fea-across-v6": bridgeFeature(
        "across",
        "acrossBridgeEscrowFactory",
        "brg-dai-v6",
        ACROSS_FACTORY,
      ),
    },
    { acrossBridgeEscrowFactory: across },
  )
  assert.equal((await tupleFor(withFeatures)).acrossBridgeEscrowFactory, across)
})

test("loadOxideManifestTuple ignores an Across feature that binds another bridge", async () => {
  const manifest = manifestV5WithFeatures({
    "fea-across-v6": bridgeFeature(
      "across",
      "acrossBridgeEscrowFactory",
      "brg-susds-v6",
      ACROSS_FACTORY,
    ),
  })

  assert.equal((await tupleFor(manifest)).acrossBridgeEscrowFactory, undefined)
  assert.equal((await tupleFor(manifest, SUSDS_PORTAL)).acrossBridgeEscrowFactory, ACROSS_FACTORY)
})

test("loadOxideManifestTuple rejects two Across features for one bridge", async () => {
  const manifest = manifestV5WithFeatures({
    "fea-across-a": bridgeFeature(
      "across",
      "acrossBridgeEscrowFactory",
      "brg-dai-v6",
      ACROSS_FACTORY,
    ),
    "fea-across-b": bridgeFeature(
      "across",
      "acrossBridgeEscrowFactory",
      "brg-dai-v6",
      "0x00000000000000000000000000000000000005a3",
    ),
  })

  await assert.rejects(
    tupleFor(manifest),
    /more than one across feature \(fea-across-a, fea-across-b\)/,
  )
})

const RELAY = {
  ledger: "0x1c0f3d3e4a53f4e6b44d23a27d7a0d2c4f0e7a05b1c7c0e3d29c1f6e7f5a4b31",
  sponsor: "0x0b7e5d9c1a4f3e2d6c8b0a9f7e5d3c1b2a4f6e8d0c2b4a6f8e0d2c4b6a8f0e21",
  vault: "0x00000000000000000000000000000000000000b1",
  executor: "0x00000000000000000000000000000000000000b2",
  exitAdapter: "0x00000000000000000000000000000000000000b3",
}

function loadWithRelay(relay) {
  return loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(manifest(relay === undefined ? {} : { relay })),
  })
}

test("loadOxideManifestTuple reads no relay from a deployment that publishes none", async () => {
  const tuple = await loadWithRelay(undefined)

  assert.equal(tuple.relay, undefined)
  assert.equal(
    tuple.l2Broadcaster,
    "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8",
  )
})

test("loadOxideManifestTuple reads the deployment's relay contracts", async () => {
  const tuple = await loadWithRelay(RELAY)

  assert.deepEqual(tuple.relay, RELAY)
})

test("loadOxideManifestTuple reads a relay that serves no withdrawals", async () => {
  const { exitAdapter: _, ...relay } = RELAY
  const tuple = await loadWithRelay(relay)

  assert.deepEqual(tuple.relay, relay)
})

test("loadOxideManifestTuple shares a schema v5 deployment's relay with each bridge", async () => {
  const v5 = manifestV5([
    {
      key: "dai",
      portal: PORTAL,
      token: DAI,
      l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
    },
  ])
  v5.deployments[0].relay = RELAY
  const tuple = await loadOxideManifestTuple({
    manifestUrl: MANIFEST_URL,
    portal: PORTAL,
    network: Network.TESTNET,
    fetchImpl: jsonFetch(v5),
  })

  assert.deepEqual(tuple.relay, RELAY)
})

for (const [name, relay, error] of [
  ["a relay that is not an object", "0x01", /relay is not an object/],
  ["a relay without a sponsor", { ...RELAY, sponsor: undefined }, /relay\.sponsor is missing/],
  ["a relay with an L1 address as its ledger", { ...RELAY, ledger: RELAY.vault }, /relay\.ledger/],
  [
    "a relay with a zero vault",
    { ...RELAY, vault: "0x0000000000000000000000000000000000000000" },
    /relay\.vault is the zero address/,
  ],
  ["a relay with a malformed executor", { ...RELAY, executor: "0x12" }, /relay\.executor/],
  ["a relay with a malformed exit adapter", { ...RELAY, exitAdapter: "" }, /relay\.exitAdapter/],
]) {
  test(`loadOxideManifestTuple rejects ${name}`, async () => {
    await assert.rejects(loadWithRelay(relay), error)
  })
}
