/**
 * Integration test: ZK Sponsor Flow (fee_entrypoint_sponsor_zk)
 *
 * Uses the fixture cert chain proof + derived Grumpkin key to send a
 * sponsored transaction without backend trust.
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil (`anvil`).
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import {
  L1_CHAIN_ID,
  getSponsoredFeePaymentMethod,
  getSponsoredFPCInstance,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { ContractFunctionInteraction, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { Fr } from "@aztec/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { GasSettings } from "@aztec/stdlib/gas"
import { deriveKeys } from "@aztec/stdlib/keys"
import { createHash } from "crypto"

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ObsidionFPCContract } from "../../../../aztec-contracts/src/artifacts/ObsidionFPC.js"
import { ZKAppAttestFeePaymentMethod } from "../../../../aztec-contracts/src/feePaymentMethod/zk_app_attest_fee_payment_method.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { getUtcDateInt } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { profileInteraction } from "../utils.js"

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"
const KEY_DERIVATION_DOMAIN_SEP = 0x41505041 // "APPA"
const SPONSOR_ZK_SELECTOR = 0x3c8872e1

// Paths to fixture proof/vkey
const PROOF_DIR = join(
  __dirname,
  "../../../../aztec-contracts/test/fixtures/circuits/app_attest_key_derivation/target/proof",
)
const VK_DIR = join(
  __dirname,
  "../../../../aztec-contracts/test/fixtures/circuits/app_attest_key_derivation/target/vk",
)
const CERT_CHAIN_FIXTURE = join(
  __dirname,
  "../../../../aztec-contracts/test/fixtures/cert-chain/cert-chain-valid_dev.json",
)

/**
 * Convert a byte array to a Field (with reduction for values >= modulus).
 */
function bytesToField(bytes: number[]): Fr {
  return Fr.fromBufferReduce(Buffer.from(bytes))
}

/**
 * Load the 115-element verification key from the binary vk file.
 */
function loadVkey(): Fr[] {
  const vkBuf = readFileSync(join(VK_DIR, "vk"))
  const fields: Fr[] = []
  for (let i = 0; i < 115; i++) {
    fields.push(Fr.fromBuffer(Buffer.from(vkBuf.subarray(i * 32, (i + 1) * 32))))
  }
  return fields
}

/**
 * Load the 500-element proof from the JSON proof file.
 */
function loadProof(): Fr[] {
  const proofJson = JSON.parse(readFileSync(join(PROOF_DIR, "proof.json"), "utf-8"))
  return (proofJson.proof as string[]).map((hex: string) => Fr.fromHexString(hex))
}

/**
 * Derive the Grumpkin keypair from the P256 key material in the fixture.
 * Returns { privateKey: GrumpkinScalar, publicKeyX: Fr, publicKeyY: Fr }
 */
async function deriveGrumpkinKey(fixture: any) {
  const skField = bytesToField(fixture.p256_private_key)
  const pkXField = bytesToField(fixture.credential_pk_x)
  const pkYField = bytesToField(fixture.credential_pk_y)
  const domainSep = new Fr(BigInt(KEY_DERIVATION_DOMAIN_SEP))

  const skGrumpkin = await poseidon2Hash([skField, pkXField, pkYField, domainSep])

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

/**
 * Compute the Poseidon2 vkey hash matching the contract's VKEY_HASH_SEP = 115.
 */
async function computeVkeyHash(vkey: Fr[]): Promise<Fr> {
  return poseidon2Hash(vkey)
}

// Load ObsidionFPC artifact
async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../../aztec-contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

describe("ZK Sponsor Flow Integration", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let fpcAddress: AztecAddress
  let tokenContract: any
  let sponsoredFeePaymentMethod: any

  // Cert chain proof artifacts
  let certChainVkey: Fr[]
  let certChainProof: Fr[]
  let grumpkinPkX: Fr
  let grumpkinPkY: Fr
  let grumpkinPrivKey: GrumpkinScalar
  let schnorr: Schnorr
  let userIdHashFr: Fr
  let tpkMHash: Fr

  beforeAll(async () => {
    // Load cert chain fixture and derive keys
    const fixture = JSON.parse(readFileSync(CERT_CHAIN_FIXTURE, "utf-8"))
    certChainVkey = loadVkey()
    certChainProof = loadProof()

    expect(certChainVkey.length).toBe(115)
    expect(certChainProof.length).toBe(500)

    const derived = await deriveGrumpkinKey(fixture)
    grumpkinPrivKey = derived.privateKey
    grumpkinPkX = derived.publicKeyX
    grumpkinPkY = derived.publicKeyY
    schnorr = derived.schnorr

    // Verify derived key matches proof public outputs
    const publicInputs = JSON.parse(readFileSync(join(PROOF_DIR, "public_inputs.json"), "utf-8"))
    expect(grumpkinPkX.toString()).toBe(publicInputs.public_inputs[0])
    expect(grumpkinPkY.toString()).toBe(publicInputs.public_inputs[1])
    console.log("Grumpkin key derived and verified against proof outputs")

    // Compute userIdHash = SHA256(P256 uncompressed pubkey)
    const p256PubUncompressed = Buffer.concat([
      Buffer.from([0x04]),
      Buffer.from(fixture.credential_pk_x),
      Buffer.from(fixture.credential_pk_y),
    ])
    const userIdDigest = createHash("sha256").update(p256PubUncompressed).digest()
    userIdHashFr = Fr.fromBufferReduce(userIdDigest)

    // --- Setup Aztec sandbox ---
    const node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)
    wallet.enableSimulatedSimulations()

    const accountsData = await getInitialTestAccountsData()
    const accounts = await Promise.all(
      accountsData.map(async (accountData) => {
        const manager = await wallet.createSchnorrAccount(
          accountData.secret,
          accountData.salt,
          accountData.signingKey,
        )
        const completeAddress = await manager.getCompleteAddress()
        return manager.getAccountContract().getAccount(completeAddress) as BaseAccount
      }),
    )

    deployerAccount = accounts[0]
    await wallet.registerSender(deployerAccount.getAddress())

    // Register sponsored FPC for bootstrapping
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
    deployOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    }

    // Setup L1 client for fee juice bridging
    const hdAccount = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })
    const l1Client = createExtendedL1Client(
      [L1_RPC_URL],
      hdAccount,
      createEthereumChain([L1_RPC_URL], L1_CHAIN_ID.LOCAL).chainInfo,
    )

    const portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    // Compute vkey hash for the constructor
    const vkeyHash = await computeVkeyHash(certChainVkey)
    console.log("VKey hash:", vkeyHash.toString())

    // Deploy ObsidionFPC with the cert chain vkey hash
    // Use the derived Grumpkin pubkey as operator key (it's on-curve, satisfies constructor check)
    const fpcArtifact = await getObsidionFPCArtifact()
    console.log("Deploying ObsidionFPC with cert chain vkey hash...")
    const deployment = ObsidionFPCContract.deploy(
      wallet,
      fpcArtifact,
      deployerAccount.getAddress(),
      grumpkinPkX,
      grumpkinPkY,
      vkeyHash,
    )

    const deployResult = await deployment.send(deployOptions)
    fpcAddress = deployResult.contract.address
    console.log("ObsidionFPC deployed at:", fpcAddress.toString())

    // Register with PXE
    const instance = await wallet.node.getContract(fpcAddress)
    await wallet.pxe.registerContract({
      instance: instance!,
      artifact: fpcArtifact,
    })
    await wallet.pxe.registerContractClass(fpcArtifact)

    // Fund ObsidionFPC with fee juice
    console.log("Bridging fee juice to ObsidionFPC...")
    const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    await sendEmptyTxs(wallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(bridgeResult.messageHash), {
      timeoutSeconds: 120,
    })

    await feeJuiceContract.methods
      .claim(fpcAddress, bridgeResult.claimAmount, bridgeResult.claimSecret, bridgeResult.messageLeafIndex)
      .send({ from: deployerAccount.getAddress() })

    const fpcBalance = await feeJuiceContract.methods
      .balance_of_public(fpcAddress)
      .simulate({ from: deployerAccount.getAddress() })
    console.log("ObsidionFPC fee juice balance:", fpcBalance.toString())

    // Deploy test token
    const { contract: token } = await deployTestToken(
      wallet,
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      deployerAccount.getAddress(),
      0n,
      undefined,
      "Test USDC",
      "USDC",
      18n,
      deployOptions,
    )
    tokenContract = token
    console.log("Token deployed:", token.address.toString())

    // Compute tpkMHash once — it doesn't change between tests
    const accountsData2 = await getInitialTestAccountsData()
    const keys = await deriveKeys(accountsData2[0].secret)
    const tpkM = keys.publicKeys.masterTaggingPublicKey
    tpkMHash = await poseidon2Hash([tpkM.x, tpkM.y])
  })

  /**
   * Build a ZK fee payment method for a given date + txIndex.
   * Returns { paymentMethod, sendOptions } ready for send().
   */
  async function buildZkPaymentMethod(date: number, txIndex: number) {
    // Sign the approval hash with the derived Grumpkin key
    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(date), BigInt(txIndex), userIdHashFr, tpkMHash],
      SPONSOR_ZK_SELECTOR,
    )

    const signature = await schnorr.constructSignature(
      approvalHash.toBuffer(),
      grumpkinPrivKey,
    )
    const sigBytes = Array.from(signature.toBuffer())

    // Estimate gas
    const gasSettings = GasSettings.default({
      maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
    })

    const interaction: ContractFunctionInteraction = tokenContract.methods.mint_to_private(
      deployerAccount.getAddress(),
      1n,
    )

    const simResult = await interaction.simulate({
      from: deployerAccount.getAddress(),
      fee: { gasSettings, estimateGas: true, estimatedGasPadding: 0.1 },
    })

    const billedGas = simResult.estimatedGas!.gasLimits.add(simResult.estimatedGas!.teardownGasLimits)
    const maxFee = billedGas.computeFee(gasSettings.maxFeesPerGas).toBigInt() * 200n // large buffer for ZK overhead

    const paymentMethod = new ZKAppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      certChainVkey,
      certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      sigBytes,
      date,
      txIndex,
      userIdHashFr,
      maxFee,
    )

    const sendOptions: SendInteractionOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod },
    }

    return { paymentMethod, sendOptions, interaction }
  }

  it("should send a ZK-sponsored transaction (txIndex=0)", async () => {
    const date = getUtcDateInt()
    const { sendOptions, interaction } = await buildZkPaymentMethod(date, 0)

    console.log("Sending ZK-sponsored tx (txIndex=0)...")
    await profileInteraction(interaction, sendOptions)

    const tx = await interaction.send(sendOptions)
    expect(tx).toBeDefined()

    console.log("ZK sponsor tx fee:", tx.receipt.transactionFee)
    console.log("ZK sponsor tx hash:", tx.receipt.txHash.toString())

    const balance = await tokenContract.methods
      .balance_of_private(deployerAccount.getAddress())
      .simulate({ from: deployerAccount.getAddress() })
    console.log("balance:", balance)
  })

  it("should send a second ZK-sponsored tx (txIndex=1)", async () => {
    const date = getUtcDateInt()
    const { sendOptions, interaction } = await buildZkPaymentMethod(date, 1)

    console.log("Sending ZK-sponsored tx (txIndex=1)...")
    const tx = await interaction.send(sendOptions)
    expect(tx).toBeDefined()

    console.log("ZK sponsor tx (txIndex=1) fee:", tx.receipt.transactionFee)
    console.log("ZK sponsor tx (txIndex=1) hash:", tx.receipt.txHash.toString())
  })

  it("should reject duplicate nullifier (same date + txIndex)", async () => {
    const date = getUtcDateInt()
    // txIndex=0 was already consumed by the first test — replaying should fail
    const { sendOptions } = await buildZkPaymentMethod(date, 0)

    const replayInteraction = tokenContract.methods.mint_to_private(
      deployerAccount.getAddress(),
      1n,
    )

    await expect(
      replayInteraction.send(sendOptions),
    ).rejects.toThrow()
  })

  it("should reject txIndex >= MAX_DAILY_TX (txIndex=20)", async () => {
    const date = getUtcDateInt()
    // The contract asserts tx_index < 20, so txIndex=20 should fail during simulation
    const { sendOptions } = await buildZkPaymentMethod(date, 20)

    const interaction = tokenContract.methods.mint_to_private(
      deployerAccount.getAddress(),
      1n,
    )

    await expect(
      interaction.send(sendOptions),
    ).rejects.toThrow()
  })
})
