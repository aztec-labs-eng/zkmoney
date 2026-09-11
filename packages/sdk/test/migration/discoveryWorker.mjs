import { createRequire } from "node:module"
import { readFile, writeFile, rename } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"

// Resolve the entire relayer in its independently installed module realm.
const config = JSON.parse(await readFile(process.argv[2], "utf8"))
const require = createRequire(resolve(config.runtime, "yarn-project/package.json"))
const fromRuntime = (name) => import(pathToFileURL(require.resolve(name)).href)
const { createAztecNodeClient } = await fromRuntime("@aztec/aztec.js/node")
const { AztecAddress, EthAddress } = await fromRuntime("@aztec/aztec.js/addresses")
const { createPublicClient, http } = await fromRuntime("viem")
const { readSIPAImplementations } = await fromRuntime("@oxide/l1-contracts")
const { openSqliteStateStore } = await fromRuntime("@oxide/oxide-relayer/state/sqlite_store.js")
const { SIPASyncer } = await fromRuntime("@oxide/oxide-relayer/deposits/sipa_syncer.js")
const { ResolverRegistryReader } = await fromRuntime(
  "@oxide/oxide-relayer/deposits/resolver_registry.js",
)
const { L1OperationSyncer } = await fromRuntime(
  "@oxide/oxide-relayer/l1_operations/l1_operation_syncer.js",
)
const node = createAztecNodeClient(config.nodeUrl)
const publicClient = createPublicClient({ transport: http(config.l1Url) })
const store = await openSqliteStateStore(config.database, {
  chainId: BigInt(config.chainId),
  portal: config.portal,
  l2Token: config.l2Token,
  rollupVersion: BigInt(config.rollupVersion),
  registry: config.registry,
  sipaBroadcaster: config.broadcaster,
})
const common = {
  node,
  store,
  sipaBroadcaster: AztecAddress.fromStringUnsafe(config.broadcaster),
  networkName: "migration",
}
const registry = EthAddress.fromString(config.registry)
const resolverReader = new ResolverRegistryReader({
  publicClient,
  registry,
  accountMetadataRegistry: EthAddress.fromString(config.metadataRegistry),
  scope: "all",
  resolverRefreshMs: 0,
})
const sipas = new SIPASyncer({
  ...common,
  publicClient,
  resolverReader,
  registry,
  sipaFactory: EthAddress.fromString(config.factory),
  rollupVersion: BigInt(config.rollupVersion),
  blessedSIPAImplementations: (
    await readSIPAImplementations(publicClient, config.factory, config.pool)
  ).map(EthAddress.fromString),
})
const operations = new L1OperationSyncer(common)
let settlement
let operationSettlement
let liveWithdrawalProcessor
let sanctions
if (config.settlement) {
  const { DepositRelayer } = await fromRuntime("@oxide/oxide-relayer/deposits/deposit_relayer.js")
  const { createRelayerL1Client } = await fromRuntime("@oxide/oxide-relayer/relayer_submission.js")
  const { ChainlinkPriceOracle } = await fromRuntime("@atlatl/atlatl-js/chainlink_price_oracle.js")
  const { createRelayerL1TxUtils } = await fromRuntime("@atlatl/atlatl-js/relayer_l1_tx_utils.js")
  const { OfacSdnList } = await fromRuntime("@oxide/watcher-lib/sanctions")
  const { privateKeyToAccount } = await fromRuntime("viem/accounts")
  const { foundry } = await fromRuntime("viem/chains")
  // Anvil account 3, separate from the fixture deployer and sequencer nonce spaces.
  const signer = privateKeyToAccount(
    "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  )
  const client = createRelayerL1Client(config.l1Url, undefined, signer, foundry)
  sanctions = await OfacSdnList.start(
    "data:application/xml," +
      encodeURIComponent(
        "<sdnList><sdnEntry><idList><id><idType>Digital Currency Address - ETH</idType><idNumber>0x000000000000000000000000000000000000dead</idNumber></id></idList></sdnEntry></sdnList>",
      ),
  )
  const priceOracle = new ChainlinkPriceOracle(publicClient, { chainId: BigInt(config.chainId) })
  const l1TxUtils = createRelayerL1TxUtils(client, {
    checkIntervalMs: 100,
    // Anvil gas policy; the upstream profitability checks remain enabled.
    maxGwei: 0.01,
    minimumPriorityFeePerGas: 0,
  })
  if (config.settlement.executor) {
    const { L1OperationRelayer } = await fromRuntime(
      "@oxide/oxide-relayer/l1_operations/l1_operation_relayer.js",
    )
    operationSettlement = L1OperationRelayer.create({
      ...common,
      rollupVersion: BigInt(config.rollupVersion),
      executor: EthAddress.fromString(config.settlement.executor),
      l1OperationsSubmission: { retryBackoffMs: 100, maxRetries: 3 },
      priceOracle,
      l1TxUtils,
    })
    if (config.settlement.liveSource) {
      const source = config.settlement.liveSource
      const { OxideTippedWithdrawalProcessor } = await fromRuntime(
        "@oxide/atlatl-oxide/withdrawal/index.js",
      )
      const { LocalTeeSigner } = await fromRuntime("@oxide/tee-enclave/signer.js")
      const { SignatureBudget } = await fromRuntime("@oxide/tee-enclave/signature_budget.js")
      const { Buffer32 } = await fromRuntime("@aztec/foundation/buffer")
      liveWithdrawalProcessor = await OxideTippedWithdrawalProcessor.create({
        node,
        poolAddress: EthAddress.fromString(source.pool),
        portalAddress: EthAddress.fromString(source.portal),
        subsidyManagerAddress: EthAddress.fromString(source.subsidyManager),
        operationExecutor: EthAddress.fromString(config.settlement.executor),
        teeSigner: new LocalTeeSigner(
          Buffer32.fromString(source.teeSecret),
          {
            l1Portal: EthAddress.fromString(source.portal),
            l1ChainId: BigInt(config.chainId),
            l2Portal: AztecAddress.fromStringUnsafe(source.l2Token),
            rollupVersion: BigInt(config.rollupVersion),
          },
          SignatureBudget.create(),
        ),
        l1TxUtils,
        priceOracle,
        allowUnprofitable: false,
        deferralBackoffMs: 100,
      })
      await liveWithdrawalProcessor.start()
    }
  }
  settlement = await DepositRelayer.create({
    ...common,
    publicClient,
    registry,
    accountMetadataRegistry: EthAddress.fromString(config.metadataRegistry),
    sipaFactory: EthAddress.fromString(config.factory),
    pool: EthAddress.fromString(config.pool),
    portal: EthAddress.fromString(config.portal),
    rollupVersion: BigInt(config.rollupVersion),
    chainId: BigInt(config.chainId),
    resolverScope: "all",
    resolverAllowlist: [],
    depositSubsidyManager: EthAddress.fromString(config.settlement.depositSubsidyManager),
    depositSubmission: { minProfit: 0n, retryBackoffMs: 100, batchSize: 1 },
    priceOracle,
    allowUnprofitable: false,
    sanctionsList: sanctions,
    l1TxUtils,
  })
}
let stopped = false
process.on("SIGTERM", () => {
  stopped = true
})
try {
  while (!stopped) {
    if (settlement) await settlement.runOnce()
    else await sipas.runOnce()
    if (operationSettlement) await operationSettlement.runOnce()
    else await operations.runOnce()
    const known = await store.listKnownSIPAs()
    const pending = await store.listPendingL1Operations()
    await writeFile(
      `${config.status}.tmp`,
      JSON.stringify({
        ready: true,
        sipas: known.map((s) => ({
          address: s.sipa.toString(),
          payload: s.intentPayload.toString("hex"),
        })),
        operations: pending.map((o) => ({
          id: o.operationId,
          calldata: o.calldata.toString("hex"),
        })),
      }),
    )
    await rename(`${config.status}.tmp`, config.status)
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
} finally {
  await liveWithdrawalProcessor?.stop()
  sanctions?.stop()
  await store.close()
}
// The relayer's crypto/runtime imports can retain native worker handles. All durable state
// is closed above; this process is the test-owned worker's entrypoint, so finish explicitly.
process.exit(0)
