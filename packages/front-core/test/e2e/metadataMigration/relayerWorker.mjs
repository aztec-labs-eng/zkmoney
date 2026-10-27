// Oxide's relayer, run from the sandbox runner's runtime copy in that copy's own module realm (see its run.sh).
import { createRequire } from "node:module"
import { readFile, rename, writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"

const config = JSON.parse(await readFile(process.argv[2], "utf8"))
const require = createRequire(resolve(config.runtime, "yarn-project/package.json"))
const fromRuntime = (name) => import(pathToFileURL(require.resolve(name)).href)
const { runRelayer } = await fromRuntime("@oxide/oxide-relayer")
const { AztecAddress } = await fromRuntime("@aztec-labs/aztec.js/addresses")
const { EthAddress } = await fromRuntime("@aztec-labs/foundation/eth-address")

// The relayer starts a withdrawal signer for every deployment. An unregistered key serves: a deployment with no
// withdrawals never asks it to sign.
const { LocalTeeSigner } = await fromRuntime("@oxide/tee-enclave/signer.js")
const { SignatureBudget } = await fromRuntime("@oxide/tee-enclave/signature_budget.js")
const { PortalLink } = await fromRuntime("@oxide/oxide-lib/types.js")
const { Buffer32 } = await fromRuntime("@aztec-labs/foundation/buffer")
const signer = new LocalTeeSigner(
  Buffer32.random(),
  PortalLink.from({
    l1Portal: EthAddress.fromString(config.deployment.portal),
    l2Token: AztecAddress.fromStringUnsafe(config.deployment.l2Token),
    teeRegistry: EthAddress.ZERO,
  }),
  SignatureBudget.create(),
)
// A registered enclave is the signer plus its TeeRegistry leaf, which every operation signature names.
const leafIndex = 0n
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

const shutdown = new AbortController()
let failure
const relayer = runRelayer(
  {
    deploymentEnvManifestUrl: config.manifest,
    portal: EthAddress.fromString(config.deployment.portal),
    excludePortals: [],
    readL1RpcUrl: config.l1Url,
    flashbotsBlockRange: 25,
    aztecNodeUrl: config.nodeUrl,
    modes: ["l1-operations"],
    signer: { backend: "env", privateKeyEnvVar: "METADATA_MIGRATION_RELAYER_KEY" },
    state: { backend: "sqlite", sqlitePath: config.state },
    sdnUrl: config.sdnUrl,
    allowUnprofitable: config.allowUnprofitable,
    l1OperationsPollIntervalMs: 500,
    l1OperationsSubmission: { retryBackoffMs: 500, maxPendingAgeMs: 60 * 60_000 },
  },
  { shutdownSignal: shutdown.signal, teeSigner },
).catch((error) => {
  failure = error
})

process.on("SIGTERM", () => shutdown.abort())
await writeFile(`${config.status}.tmp`, JSON.stringify({ ready: true }))
await rename(`${config.status}.tmp`, config.status)
while (!shutdown.signal.aborted && !failure) await new Promise((done) => setTimeout(done, 200))
await relayer
if (failure) {
  console.error(failure)
  process.exit(1)
}
// The relayer's runtime can retain native worker handles after its state is closed.
process.exit(0)
