// The relayer, @obsidion/oxide-relayer's build, in a process of its own so a test can restart it over its state.
import { readFile, rename, writeFile } from "node:fs/promises"

import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { runRelayer } from "@obsidion/oxide-relayer/main.js"
import { PortalLink } from "@oxide/oxide-lib/types.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"

const config = JSON.parse(await readFile(process.argv[2], "utf8"))

// The relayer starts a withdrawal signer for every deployment. An unregistered key serves: a deployment with no
// withdrawals never asks it to sign.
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
  signFrozenDepositsRefundFinalization: (input) =>
    signer.signFrozenDepositsRefundFinalization(input),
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
