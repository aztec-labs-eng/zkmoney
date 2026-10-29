// Starts the local network's node on a restored data directory, against the rollup a restored anvil
// already holds. `aztec start --local-network` always deploys a new rollup, and no setting skips
// that while still accepting transactions. This is `createLocalNetwork` without the L1 deploy and
// the test-account setup: the node reopens its saved world state, so the genesis is never rebuilt.
// It runs on the pinned toolchain's packages (AZTEC_NODE_MODULES), the same ones `aztec start` runs.
// Rule exception and removal condition: docs/conventions/sandbox-snapshots.md.
import { createRequire } from "node:module"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

// What createLocalNetwork sets on top of the env. test/native/resume-node.test.mjs fails when
// upstream's keys or defaults change.
export const LOCAL_NETWORK_DEFAULTS = {
  skipOrphanProposedBlockPruning: true,
  allowEphemeralSigningProtection: true,
  allowUnsafeInboxCatchupCapacity: true,
  useAutomineSequencer: true,
  automineEnableProveEpoch: true,
  realProofs: false,
  aztecEpochDuration: 4,
  aztecProofSubmissionEpochs: 2,
}
export const COMPUTED_KEYS = ["txPublicSetupAllowListExtend"]

async function main() {
  const modules = process.env.AZTEC_NODE_MODULES
  const require = createRequire(join(modules, "@aztec-labs/aztec/package.json"))
  const load = (specifier) => import(pathToFileURL(require.resolve(specifier)).href)
  const aztecDest = join(modules, "@aztec-labs/aztec/dest")
  const [
    { createAztecNode },
    { getTokenAllowedSetupFunctions },
    { registerAztecNodeRpcHandlers },
    { getConfigEnvVars },
    { createBlobClient },
    { SecretValue },
    { EthAddress },
    { createNamespacedSafeJsonRpcServer, startHttpRpcServer },
    { TestDateProvider },
    telemetry,
    { getGenesisValues },
    { privateKeyToAddress },
  ] = await Promise.all([
    import(pathToFileURL(join(aztecDest, "local-network/local-network.js")).href),
    import(pathToFileURL(join(aztecDest, "testing/token_allowed_setup.js")).href),
    load("@aztec-labs/aztec-node"),
    load("@aztec-labs/aztec-node/config"),
    load("@aztec-labs/blob-client/client"),
    load("@aztec-labs/foundation/config"),
    load("@aztec-labs/foundation/eth-address"),
    load("@aztec-labs/foundation/json-rpc/server"),
    load("@aztec-labs/foundation/timer"),
    load("@aztec-labs/telemetry-client"),
    load("@aztec-labs/world-state/testing"),
    load("viem/accounts"),
  ])

  const validator = process.env.RESUME_VALIDATOR_PRIVATE_KEY
  const config = {
    ...getConfigEnvVars(),
    l1RpcUrls: ["http://127.0.0.1:8545"],
    sequencerPublisherPrivateKeys: [new SecretValue(process.env.SEQ_PUBLISHER_PRIVATE_KEYS)],
    validatorPrivateKeys: new SecretValue([validator]),
    coinbase: EthAddress.fromString(privateKeyToAddress(validator)),
    ...LOCAL_NETWORK_DEFAULTS,
    txPublicSetupAllowListExtend: await getTokenAllowedSetupFunctions(),
  }
  const { genesis } = await getGenesisValues([])
  const node = await createAztecNode(
    config,
    {
      telemetry: await telemetry.initTelemetryClient(telemetry.getConfigEnvVars()),
      blobClient: createBlobClient(),
      dateProvider: new TestDateProvider(),
    },
    { genesis },
  )
  const services = {}
  const adminServices = {}
  registerAztecNodeRpcHandlers(node, services, adminServices, { debug: true })
  const { BarretenbergSync } = await load("@aztec-foundation/bb.js")
  await BarretenbergSync.initSingleton()
  const serve = (handlers, port) =>
    startHttpRpcServer(createNamespacedSafeJsonRpcServer(handlers, { http200OnError: false }), {
      port,
    })
  await serve(services, 8080)
  await serve(adminServices, 8880)
  console.log(`node resumed on :8080 at block ${await node.getBlockNumber()}`)
  const stop = async () => {
    await node.stop()
    process.exit(0)
  }
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await main()
