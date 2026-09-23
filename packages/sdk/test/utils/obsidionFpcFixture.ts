/**
 * Shared ObsidionFPC test fixture: deploy, fund, and register the FPC contract.
 * Import `setupObsidionFPC` to get a fully-funded FPC in any test file.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { Fr } from "@aztec/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { FunctionSelector, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { deriveKeys } from "@aztec/stdlib/keys"
import { poseidon2Hash as poseidon2HashFoundation } from "@aztec/foundation/crypto/poseidon"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { createLogger } from "@aztec/foundation/log"
import { GasSettings } from "@aztec/stdlib/gas"
import { BaseAccount } from "@aztec/aztec.js/account"
import { mnemonicToAccount } from "viem/accounts"
import { readFileSync } from "fs"
import { resolve, join } from "path"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { ObsidionFPCContract } from "@obsidion/contracts"
import type { AztecNode } from "@aztec/aztec.js/node"
import { getChainTimestamp } from "./email.js"
import { waitForSandboxL1ToL2Message } from "../../src/utils/helper.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import { ANVIL_TEST_MNEMONIC, L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import { ZKAppAttestFeePaymentMethod } from "../../src/feePaymentMethod/zk_app_attest_fee_payment_method.js"
import {
  CERT_CHAIN_VKEY_FIELD_COUNT,
  SPONSOR_ZK_ENTRYPOINT_SIGNATURE,
  toOnChainCertChainProof,
} from "../../src/feePaymentMethod/app_attest_vkey.js"

// ── Constants (internal) ──

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = ANVIL_TEST_MNEMONIC
const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL
const MAX_FEE = 1000000000000000000000n // 1e21

// Resolved dynamically so a contract signature change shows up as a test failure here.
// Paths to bb output from `node scripts/generate-cert-chain-proof.mjs full --prove`
const PROOF_DIR = resolve(__dirname, "../../../contracts/circuits/app_attest_chain/target/proof")
const VK_DIR = resolve(__dirname, "../../../contracts/circuits/app_attest_chain/target/vk")

// Deterministic Grumpkin seed (must match generate-cert-chain-fixtures.mjs)
const GRUMPKIN_SEED = Buffer.from([
  0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
  0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xa0, 0xb0,
])

// ── Internal helpers ──

function loadVkey(): Fr[] {
  const vkBuf = readFileSync(join(VK_DIR, "vk"))
  const fields: Fr[] = []
  for (let i = 0; i < CERT_CHAIN_VKEY_FIELD_COUNT; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

function loadProof(): Fr[] {
  const proofJson = JSON.parse(readFileSync(join(PROOF_DIR, "proof.json"), "utf-8"))
  const raw = (proofJson.proof as string[]).map((hex: string) => Fr.fromHexString(hex))
  return toOnChainCertChainProof(raw)
}

// Read from disk: obsidion_fpc is excluded from the default contract build, so a module specifier
// for its artifact would not resolve. Callers build it with `pnpm build-contracts -c obsidion_fpc`.
const OBSIDION_FPC_ARTIFACT = resolve(
  __dirname,
  "../../../contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
)

async function getObsidionFPCArtifact() {
  const artifactJson = JSON.parse(readFileSync(OBSIDION_FPC_ARTIFACT, "utf8"))
  return loadContractArtifact(artifactJson as NoirCompiledContract)
}

async function loadGrumpkinKey() {
  const privateKey = GrumpkinScalar.fromBufferReduce(GRUMPKIN_SEED)
  const schnorr = new Schnorr()
  const pubKey = await schnorr.computePublicKey(privateKey)
  const buf = pubKey.toBuffer()

  return {
    privateKey,
    schnorr,
    publicKeyX: Fr.fromBuffer(Buffer.from(buf.subarray(0, 32))),
    publicKeyY: Fr.fromBuffer(Buffer.from(buf.subarray(32, 64))),
  }
}

async function computeVkeyHash(vkey: Fr[]): Promise<Fr> {
  return poseidon2HashFoundation(vkey)
}

/**
 * Returns the packed YYYYMMDD date derived from the latest L2 block timestamp.
 * Mirrors `getChainDateInt` in packages/tooling/l2-contracts-deployer/test/fpc/utils.ts — sponsor_zk's
 * `assert_fresh_app_attest_approval` reads the anchor block header timestamp, so
 * tests must derive `date` from the chain, not the wall clock, to avoid flakes at
 * UTC midnight or against simulated time.
 */
export async function getChainDateInt(node: AztecNode): Promise<number> {
  const ts = await getChainTimestamp(node)
  const d = new Date(ts * 1000)
  return d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate()
}

// ── Exported types ──

export interface ObsidionFPCFixture {
  fpcAddress: AztecAddress
  fpcArtifact: ContractArtifact
  fpcInstance: ContractInstanceWithAddress

  // ZK sponsor state
  certChainVkey: Fr[]
  certChainProof: Fr[]
  grumpkinPkX: Fr
  grumpkinPkY: Fr
  rootCaHash: Fr
  tpkMHash: Fr
  certChainPublicInputs: Fr[]
  grumpkinPrivKey: GrumpkinScalar
  schnorrInstance: Schnorr
  vkeyHash: Fr
}

// ── Exported functions ──

/**
 * Deploy and fund an ObsidionFPC contract, returning everything needed
 * for benchmark, benchmark_teardown, and sponsor_zk entrypoints.
 */
export async function setupObsidionFPC(
  wallet: ObsidionWalletTest,
  deployerAccount: BaseAccount,
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod,
): Promise<ObsidionFPCFixture> {
  const node = wallet.node

  const bootstrapDeployOptions = {
    from: deployerAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
  }

  // 1. Load ZK cert chain proof/vk (from generate-cert-chain-proof.mjs full --prove)
  const certChainVkey = loadVkey()
  const certChainProof = loadProof()

  // 2. Grumpkin key (must match circuit public outputs for this fixture)
  const derived = await loadGrumpkinKey()
  const publicInputs = JSON.parse(readFileSync(join(PROOF_DIR, "public_inputs.json"), "utf-8"))
  if (derived.publicKeyX.toString() !== publicInputs.public_inputs[0]) {
    throw new Error("Grumpkin pk_x does not match proof public inputs; regenerate proof/vk")
  }
  if (derived.publicKeyY.toString() !== publicInputs.public_inputs[1]) {
    throw new Error("Grumpkin pk_y does not match proof public inputs; regenerate proof/vk")
  }
  if ((publicInputs.public_inputs as string[]).length !== 4) {
    throw new Error("Cert-chain proof must expose 4 public inputs; regenerate proof/vk")
  }
  const certChainPublicInputs = (publicInputs.public_inputs as string[]).map((input) =>
    Fr.fromHexString(input),
  )
  const rootCaHash = certChainPublicInputs[2]!
  const tpkMHash = certChainPublicInputs[3]!

  // 3. Deploy ObsidionFPC
  const vkeyHash = await computeVkeyHash(certChainVkey)
  const fpcArtifact = await getObsidionFPCArtifact()

  console.log("Deploying ObsidionFPC...")
  const fpcDeployment = ObsidionFPCContract.deploy(
    wallet,
    fpcArtifact,
    deployerAccount.getAddress(),
    MAX_FEE,
    rootCaHash,
    vkeyHash,
  )

  const fpcContract = await fpcDeployment.send(bootstrapDeployOptions)
  const fpcAddress = fpcContract.contract.address
  console.log("ObsidionFPC deployed at:", fpcAddress.toString())

  // 5. Register contract on PXE
  const fpcInstance = await node.getContract(fpcAddress)
  await wallet.pxe.registerContractClass(fpcArtifact)
  await wallet.pxe.registerContract(fpcInstance!)
  await wallet.pxe.registerContractClass(fpcArtifact)

  // 6. Fund ObsidionFPC with fee juice via L1 bridge
  console.log("Bridging fee juice to ObsidionFPC...")
  const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
  const l1Client = createExtendedL1Client(
    [L1_RPC_URL],
    hdAccount,
    createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
  )

  const portalManager = await L1FeeJuicePortalManager.new(node, l1Client, createLogger("FeeJuice"))

  const feeJuiceContract = FeeJuiceContract.at(
    (await node.getProtocolContractAddresses()).feeJuice,
    wallet,
  )

  const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

  // Sandbox mines only on txs, so a fixed empty-tx count races the inbox lag —
  // this helper keeps nudging blocks until the message is ready.
  await waitForSandboxL1ToL2Message(wallet, deployerAccount, Fr.fromHexString(bridgeResult.messageHash), {
    timeoutSeconds: 120,
  })

  await feeJuiceContract.methods
    .claim(
      fpcAddress,
      bridgeResult.claimAmount,
      bridgeResult.claimSecret,
      bridgeResult.messageLeafIndex,
    )
    .send({ from: deployerAccount.getAddress() })

  const fpcBalance = await feeJuiceContract.methods
    .balance_of_public(fpcAddress)
    .simulate({ from: deployerAccount.getAddress() })
  console.log("ObsidionFPC fee juice balance:", fpcBalance.toString())

  return {
    fpcAddress,
    fpcArtifact,
    fpcInstance: fpcInstance!,
    certChainVkey,
    certChainProof,
    grumpkinPkX: derived.publicKeyX,
    grumpkinPkY: derived.publicKeyY,
    rootCaHash,
    tpkMHash,
    certChainPublicInputs,
    grumpkinPrivKey: derived.privateKey,
    schnorrInstance: derived.schnorr,
    vkeyHash,
  }
}

/**
 * Register an already-deployed ObsidionFPC on an additional PXE (e.g. receiver).
 */
export async function registerObsidionFPCOnPXE(
  wallet: ObsidionWalletTest,
  fixture: ObsidionFPCFixture,
): Promise<void> {
  await wallet.pxe.registerContractClass(fixture.fpcArtifact)
  await wallet.pxe.registerContract(fixture.fpcInstance)
  await wallet.pxe.registerContractClass(fixture.fpcArtifact)
}

/**
 * Compute tpkMHash for a given account secret key.
 */
export async function computeTpkMHash(secretKey: Fr): Promise<Fr> {
  const keys = await deriveKeys(secretKey)
  return keys.publicKeys.tpkMHash
}

/**
 * Build a ZKAppAttestFeePaymentMethod for the sponsor_zk entrypoint.
 *
 * Mirrors packages/tooling/l2-contracts-deployer/test/fpc/ObsidionFPC/sponsorZk.integration.test.ts:
 *  - selector is derived from the live contract signature via FunctionSelector.fromSignature
 *  - date is supplied by the caller (use getChainDateInt(node) to match the anchor block)
 *  - tpk_m_hash defaults to the proof's public input; the on-chain check enforces that
 *    msg_sender's master tagging key matches it.
 */
export async function buildZkPaymentMethod(
  fixture: ObsidionFPCFixture,
  gasSettings: GasSettings,
  date: number,
  txIndex: number,
): Promise<ZKAppAttestFeePaymentMethod> {
  const sponsorZkSelector = (await FunctionSelector.fromSignature(SPONSOR_ZK_ENTRYPOINT_SIGNATURE))
    .value
  const approvalHash = await poseidon2HashWithSeparator(
    [BigInt(date), BigInt(txIndex), fixture.tpkMHash],
    sponsorZkSelector,
  )

  const signature = await fixture.schnorrInstance.constructSignature(
    approvalHash,
    fixture.grumpkinPrivKey,
  )
  const sigBytes = Array.from(signature.toBuffer())

  return new ZKAppAttestFeePaymentMethod(
    fixture.fpcAddress,
    gasSettings,
    fixture.certChainVkey,
    fixture.certChainProof,
    fixture.grumpkinPkX,
    fixture.grumpkinPkY,
    fixture.rootCaHash,
    fixture.tpkMHash,
    sigBytes,
    date,
    txIndex,
  )
}
