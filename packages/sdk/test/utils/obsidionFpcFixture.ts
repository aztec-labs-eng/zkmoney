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
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { loadContractArtifact } from "@aztec/stdlib/abi"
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
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import { ANVIL_TEST_MNEMONIC, L1_RPC_URL as CORE_L1_RPC_URL } from "@obsidion/core/constants"
import { ZKAppAttestFeePaymentMethod } from "../../src/feePaymentMethod/zk_app_attest_fee_payment_method.js"

// ── Constants (internal) ──

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = ANVIL_TEST_MNEMONIC
const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL
const SPONSOR_ZK_SELECTOR = 0xfb14f99a
const MAX_FEE = 1000000000000000000000n // 1e21

const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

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
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

function loadProof(): Fr[] {
  const proofJson = JSON.parse(readFileSync(join(PROOF_DIR, "proof.json"), "utf-8"))
  return (proofJson.proof as string[]).map((hex: string) => Fr.fromHexString(hex))
}

async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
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

function getUtcDateInt(): number {
  const now = new Date()
  return now.getUTCFullYear() * 10000 + (now.getUTCMonth() + 1) * 100 + now.getUTCDate()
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

  const operatorSchnorr = new Schnorr()
  const operatorPrivKey = GrumpkinScalar.fromBuffer(BACKEND_PRIVATE_KEY_BYTES)
  const operatorPubKey = await operatorSchnorr.computePublicKey(operatorPrivKey)
  const operatorPubBuf = operatorPubKey.toBuffer()
  const operatorPkX = Fr.fromBuffer(Buffer.from(operatorPubBuf.subarray(0, 32)))
  const operatorPkY = Fr.fromBuffer(Buffer.from(operatorPubBuf.subarray(32, 64)))

  console.log("Deploying ObsidionFPC...")
  const fpcDeployment = ObsidionFPCContract.deploy(
    wallet,
    fpcArtifact,
    deployerAccount.getAddress(),
    operatorPkX,
    operatorPkY,
    MAX_FEE,
  )

  const fpcContract = await fpcDeployment.send(bootstrapDeployOptions)
  const fpcAddress = fpcContract.contract.address
  console.log("ObsidionFPC deployed at:", fpcAddress.toString())

  // 5. Register contract on PXE
  const fpcInstance = await node.getContract(fpcAddress)
  await wallet.pxe.registerContract({
    instance: fpcInstance!,
    artifact: fpcArtifact,
  })
  await wallet.pxe.registerContractClass(fpcArtifact)

  const registeredFpc = ObsidionFPCContract.at(fpcAddress, fpcArtifact, wallet)
  const fpcOptions = {
    from: deployerAccount.getAddress(),
    fee: { paymentMethod: sponsoredFeePaymentMethod },
    additionalScopes: [fpcAddress],
  }
  await registeredFpc.methods.trust_vkey(vkeyHash).send(fpcOptions)
  await registeredFpc.methods.trust_root_ca(rootCaHash).send(fpcOptions)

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

  await sendEmptyTxs(wallet, deployerAccount, 2)

  await waitForL1ToL2MessageReady(node, Fr.fromHexString(bridgeResult.messageHash), {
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
  await wallet.pxe.registerContract({
    instance: fixture.fpcInstance,
    artifact: fixture.fpcArtifact,
  })
  await wallet.pxe.registerContractClass(fixture.fpcArtifact)
}

/**
 * Compute tpkMHash for a given account secret key.
 */
export async function computeTpkMHash(secretKey: Fr): Promise<Fr> {
  const keys = await deriveKeys(secretKey)
  const tpkM = keys.publicKeys.masterTaggingPublicKey
  return poseidon2HashFoundation([tpkM.x, tpkM.y])
}

/**
 * Build a ZKAppAttestFeePaymentMethod for the sponsor_zk entrypoint.
 */
export async function buildZkPaymentMethod(
  fixture: ObsidionFPCFixture,
  tpkMHash: Fr,
  txIndexCounter: { value: number },
  gasSettings: GasSettings,
  user: AztecAddress,
): Promise<ZKAppAttestFeePaymentMethod> {
  if (tpkMHash.toString() !== fixture.tpkMHash.toString()) {
    throw new Error("buildZkPaymentMethod: tpkMHash does not match cert-chain proof")
  }

  const date = getUtcDateInt()
  const txIndex = txIndexCounter.value++

  const approvalHash = await poseidon2HashWithSeparator(
    [BigInt(date), BigInt(txIndex), tpkMHash],
    SPONSOR_ZK_SELECTOR,
  )

  const signature = await fixture.schnorrInstance.constructSignature(
    approvalHash.toBuffer(),
    fixture.grumpkinPrivKey,
  )
  const sigBytes = Array.from(signature.toBuffer())

  const baseEstimate = gasSettings.getFeeLimit().toBigInt()
  const maxFee = baseEstimate * 200n

  return new ZKAppAttestFeePaymentMethod(
    fixture.fpcAddress,
    user,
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
