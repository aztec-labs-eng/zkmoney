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
import { createHash } from "crypto"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import { ObsidionFPCContract } from "../../src/artifacts/ObsidionFPC.js"
import { sendEmptyTxs } from "../../src/utils/helper.js"
import { L1_CHAIN_ID } from "../../src/utils/constants.js"
import { ZKAppAttestFeePaymentMethod } from "../../src/feePaymentMethod/zk_app_attest_fee_payment_method.js"

// ── Constants (internal) ──

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const KEY_DERIVATION_DOMAIN_SEP = 0x41505041 // "APPA"
const SPONSOR_ZK_SELECTOR = 0x3c8872e1

const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

// Paths to ZK fixtures (relative to this file -> packages/aztec-contracts root)
const PROOF_DIR = resolve(__dirname, "../../contracts/circuits/app_attest_key_derivation/target/proof")
const VK_DIR = resolve(__dirname, "../../contracts/circuits/app_attest_key_derivation/target/vk")
const CERT_CHAIN_FIXTURE = resolve(__dirname, "../fixtures/cert-chain/cert-chain-valid_dev.json")

// ── Internal helpers ──

function bytesToField(bytes: number[]): Fr {
  return Fr.fromBufferReduce(Buffer.from(bytes))
}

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
    "../../src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

async function deriveGrumpkinKey(fixture: any) {
  const skField = bytesToField(fixture.p256_private_key)
  const pkXField = bytesToField(fixture.credential_pk_x)
  const pkYField = bytesToField(fixture.credential_pk_y)
  const domainSep = new Fr(BigInt(KEY_DERIVATION_DOMAIN_SEP))

  const skGrumpkin = await poseidon2HashFoundation([skField, pkXField, pkYField, domainSep])

  const schnorr = new Schnorr()
  const privateKey = GrumpkinScalar.fromBuffer(skGrumpkin.toBuffer())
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
  grumpkinPrivKey: GrumpkinScalar
  schnorrInstance: Schnorr
  zkUserIdHashFr: Fr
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

  // 1. Load ZK cert chain fixtures
  const fixture = JSON.parse(readFileSync(CERT_CHAIN_FIXTURE, "utf-8"))
  const certChainVkey = loadVkey()
  const certChainProof = loadProof()

  // 2. Derive Grumpkin key from fixture
  const derived = await deriveGrumpkinKey(fixture)

  // 3. Compute ZK userIdHash from P256 public key
  const p256PubUncompressed = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(fixture.credential_pk_x),
    Buffer.from(fixture.credential_pk_y),
  ])
  const zkUserIdDigest = createHash("sha256").update(p256PubUncompressed).digest()
  const zkUserIdHashFr = Fr.fromBufferReduce(zkUserIdDigest)

  // 4. Deploy ObsidionFPC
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
    vkeyHash,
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

  // 6. Fund ObsidionFPC with fee juice via L1 bridge
  console.log("Bridging fee juice to ObsidionFPC...")
  const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
  const l1Client = createExtendedL1Client(
    [L1_RPC_URL],
    hdAccount,
    createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
  )

  const portalManager = await L1FeeJuicePortalManager.new(
    node,
    l1Client,
    createLogger("FeeJuice"),
  )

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
    .claim(fpcAddress, bridgeResult.claimAmount, bridgeResult.claimSecret, bridgeResult.messageLeafIndex)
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
    grumpkinPrivKey: derived.privateKey,
    schnorrInstance: derived.schnorr,
    zkUserIdHashFr,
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
): Promise<ZKAppAttestFeePaymentMethod> {
  const date = getUtcDateInt()
  const txIndex = txIndexCounter.value++

  const approvalHash = await poseidon2HashWithSeparator(
    [BigInt(date), BigInt(txIndex), fixture.zkUserIdHashFr, tpkMHash],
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
    gasSettings,
    fixture.certChainVkey,
    fixture.certChainProof,
    fixture.grumpkinPkX,
    fixture.grumpkinPkY,
    sigBytes,
    date,
    txIndex,
    fixture.zkUserIdHashFr,
    maxFee,
  )
}
