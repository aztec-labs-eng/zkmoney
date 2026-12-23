import assert from "node:assert/strict"
import { test } from "node:test"
import { MAINNET_ENS_DOMAIN, MAINNET_ENTRY_POINT, Network } from "../../dist/constants/index.js"
import { loadOxideManifestTuple } from "../../dist/oxide/index.js"

const MANIFEST_URL = "https://oxide.example/manifest.json"
const GIT_SHA = "c92f24e54e11222d5255e653d673851122cbbf04"
const PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const RAW_ENTRY_POINT = "0x00000000000000000000000000000000000000e7"
const RELAY_LEDGER = "0x087a42cac485b38d91202fe949fb2933f20185ba7a2fb1de860500379b1350c8"
const RELAY_EXECUTOR = "0x00000000000000000000000000000000000000a5"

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
        relayLedger: RELAY_LEDGER,
        relayVault: "0x00000000000000000000000000000000000000a4",
        relayExecutor: RELAY_EXECUTOR,
        oxideWithdrawer: "0x00000000000000000000000000000000000000a6",
        relayFunder: "0x00000000000000000000000000000000000000a7",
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

test("loadOxideManifestTuple gates and overlays the pinned mainnet entry", async () => {
  const cases = [
    { entryPoint: undefined, ensDomain: undefined, expected: MAINNET_ENS_DOMAIN },
    { entryPoint: RAW_ENTRY_POINT, ensDomain: "", expected: MAINNET_ENS_DOMAIN },
    { entryPoint: RAW_ENTRY_POINT, ensDomain: "zk.money", expected: "zk.money" },
    {
      entryPoint: RAW_ENTRY_POINT,
      ensDomain: "zkmoneystaging.eth",
      expected: "zkmoneystaging.eth",
    },
  ]
  for (const { entryPoint, ensDomain, expected } of cases) {
    const tuple = await loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network: Network.MAINNET,
      expectedGitSha: GIT_SHA,
      fetchImpl: jsonFetch(manifest({ entryPoint, ensDomain })),
    })

    assert.equal(tuple.entryPoint, MAINNET_ENTRY_POINT)
    assert.equal(tuple.ensDomain, expected)
    assert.equal(tuple.portal, PORTAL)
    assert.equal(Object.isFrozen(tuple), true)
  }
})

test("loadOxideManifestTuple reads the relay contracts, and mainnet needs the ones the wallet calls", async () => {
  const load = (overrides, network = Network.MAINNET) =>
    loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network,
      fetchImpl: jsonFetch(manifest(overrides)),
    })

  const tuple = await load({})
  assert.equal(tuple.relayLedger, RELAY_LEDGER)
  assert.equal(tuple.relayExecutor, RELAY_EXECUTOR)
  assert.equal(tuple.relayVault, "0x00000000000000000000000000000000000000a4")
  assert.equal(tuple.oxideWithdrawer, "0x00000000000000000000000000000000000000a6")
  assert.equal(tuple.relayFunder, "0x00000000000000000000000000000000000000a7")
  // No Broadcaster: the wallet sends nothing through one.
  assert.equal(tuple.l2Broadcaster, undefined)

  for (const field of ["relayLedger", "relayExecutor", "oxideWithdrawer"]) {
    await assert.rejects(load({ [field]: undefined }), new RegExp(field))
    const zero = `0x${"0".repeat(field === "relayLedger" ? 64 : 40)}`
    await assert.rejects(load({ [field]: zero }), new RegExp(`${field} is the zero address`))
    assert.equal((await load({ [field]: undefined }, Network.TESTNET))[field], undefined)
  }
  // The wallet calls neither the vault nor the funder directly.
  assert.equal((await load({ relayVault: undefined, relayFunder: undefined })).portal, PORTAL)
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

test("loadOxideManifestTuple reads the deployment's fee jar, and refuses a zero one", async () => {
  const DAI_BRIDGE = {
    key: "dai",
    portal: PORTAL,
    token: DAI,
    l2Token: "0x2fbdc2a4303c9855eb39b14091d57cee8575692925ffbac5c7e3e1b1e62a20c8",
  }
  const load = (fees) => {
    const body = manifestV5([DAI_BRIDGE])
    body.deployments[0].fees = fees
    const fetchImpl = jsonFetch(body)
    return loadOxideManifestTuple({
      manifestUrl: MANIFEST_URL,
      portal: PORTAL,
      network: Network.TESTNET,
      fetchImpl,
    })
  }
  const JAR = "0x65b63f30380bccb1b9ba8594e71dcb32a2a0b8f8"
  assert.equal((await load({ jar: JAR, feePool: FORWARDING_TABLE })).feeJar, JAR)
  assert.equal((await load(undefined)).feeJar, undefined)
  await assert.rejects(load({ jar: `0x${"0".repeat(40)}` }), /fees\.jar/)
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
