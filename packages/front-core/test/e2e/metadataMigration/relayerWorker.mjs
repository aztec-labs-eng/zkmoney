// Oxide's relayer, run from the sandbox runner's runtime copy in that copy's own module realm (see its run.sh).
import { createRequire } from "node:module"
import { readFile, rename, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"

const config = JSON.parse(await readFile(process.argv[2], "utf8"))
const require = createRequire(resolve(config.runtime, "yarn-project/package.json"))
const fromRuntime = (name) => import(pathToFileURL(require.resolve(name)).href)
const { openSqliteStateStore, runRelayer } = await fromRuntime("@oxide/oxide-relayer")
const { AztecAddress } = await fromRuntime("@aztec-labs/aztec.js/addresses")
const { EthAddress } = await fromRuntime("@aztec-labs/foundation/eth-address")

// The relayer starts a withdrawal signer for every deployment. Without a source enclave, an unregistered key serves:
// a deployment with no withdrawals never asks it to sign.
const { LocalTeeSigner } = await fromRuntime("@oxide/tee-enclave/signer.js")
const { SignatureBudget } = await fromRuntime("@oxide/tee-enclave/signature_budget.js")
const { PortalLink } = await fromRuntime("@oxide/oxide-lib/types.js")
const { Buffer32 } = await fromRuntime("@aztec-labs/foundation/buffer")
const t = config.teeSigner ?? {
  secret: Buffer32.random().toString(),
  portal: config.deployment.portal,
  l2Token: config.deployment.l2Token,
  teeRegistry: EthAddress.ZERO.toString(),
  leafIndex: "0",
}
const signer = new LocalTeeSigner(
  Buffer32.fromString(t.secret),
  PortalLink.from({
    l1Portal: EthAddress.fromString(t.portal),
    l2Token: AztecAddress.fromStringUnsafe(t.l2Token),
    teeRegistry: EthAddress.fromString(t.teeRegistry),
  }),
  SignatureBudget.create(),
)
// A registered enclave is the signer plus its TeeRegistry leaf, which every operation signature names.
const leafIndex = BigInt(t.leafIndex)
const teeSigner = {
  publicKey: signer.publicKey,
  ethAddress: signer.ethAddress,
  encryptionPublicKey: signer.encryptionPublicKey,
  teeRegistry: signer.teeRegistry,
  signTokenOperation: async (operation) => ({
    ...(await signer.signTokenOperation(operation)),
    publicKey: signer.publicKey,
    registrationLeafIndex: leafIndex,
  }),
  signWithdrawalFinalization: (input) => signer.signWithdrawalFinalization(input),
  signFrozenNotesRefundFinalization: (input) => signer.signFrozenNotesRefundFinalization(input),
  signFrozenDepositsRefundFinalization: (input) => signer.signFrozenDepositsRefundFinalization(input),
  signUnprocessedDepositRefundFinalization: (input) =>
    signer.signUnprocessedDepositRefundFinalization(input),
}

process.env.METADATA_MIGRATION_RELAYER_KEY = config.privateKey
const statePath = (portal) => config.state.replace("{portal}", portal.toLowerCase())
const pinned = config.deployment
const store = await openSqliteStateStore(statePath(pinned.portal), {
  chainId: BigInt(config.chainId),
  portal: pinned.portal,
  l2Token: pinned.l2Token,
  rollupVersion: BigInt(pinned.rollupVersion),
  broadcaster: pinned.l2Broadcaster,
})
const watch = new Set(config.watch)
async function rows() {
  const added = await readFile(`${config.status}.watch`, "utf8").catch(() => "[]")
  for (const id of JSON.parse(added)) watch.add(id)
  const operations = {}
  for (const id of watch) {
    const row = await store.getPendingL1Operation(id)
    if (row) operations[id] = { status: row.status, reason: row.lastReason, attempts: row.attempts }
  }
  return operations
}
// Snapshot before discovery starts, so these rows can only have come from the store.
await writeFile(`${config.status}.stored`, JSON.stringify(await rows()))

const shutdown = new AbortController()
let failure
const relayer = runRelayer(
  {
    deploymentEnvManifestUrl: config.manifest,
    portal: EthAddress.fromString(pinned.portal),
    excludePortals: [],
    readL1RpcUrl: config.l1Url,
    flashbotsBlockRange: 25,
    aztecNodeUrl: config.nodeUrl,
    modes: ["l1-operations"],
    signer: { backend: "env", privateKeyEnvVar: "METADATA_MIGRATION_RELAYER_KEY" },
    state: { backend: "sqlite", sqlitePath: config.state },
    sdnUrl: config.sdnUrl,
    disableSubmission: config.disableSubmission,
    allowUnprofitable: config.allowUnprofitable,
    l1OperationsPollIntervalMs: 500,
    l1OperationsSubmission: { retryBackoffMs: 500, maxPendingAgeMs: 60 * 60_000 },
  },
  { shutdownSignal: shutdown.signal, teeSigner },
).catch((error) => {
  failure = error
})

process.on("SIGTERM", () => shutdown.abort())
while (!shutdown.signal.aborted && !failure) {
  const operations = await rows()
  await writeFile(`${config.status}.tmp`, JSON.stringify({ ready: true, operations }))
  await rename(`${config.status}.tmp`, config.status)
  await new Promise((done) => setTimeout(done, 200))
}
await relayer
await store.close()
if (failure) {
  console.error(failure)
  process.exit(1)
}
// The relayer's runtime can retain native worker handles after its state is closed.
process.exit(0)
