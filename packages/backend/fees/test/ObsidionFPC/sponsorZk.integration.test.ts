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
import { L1_CHAIN_ID, getSponsoredFeePaymentMethod, getSponsoredFPCInstance } from "@obsidion/sdk"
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
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { poseidon2Hash, poseidon2HashWithSeparator } from "@aztec/foundation/crypto/poseidon"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { GasSettings } from "@aztec/stdlib/gas"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { ObsidionFPCContract } from "../../../../contracts/src/artifacts/ObsidionFPC.js"
import { ZKAppAttestFeePaymentMethod } from "../../../../sdk/src/feePaymentMethod/zk_app_attest_fee_payment_method.js"
import { sendEmptyTxs, ObsidionWallet } from "@obsidion/sdk"
import { deployTestToken } from "../../../../sdk/test/utils/helper.js"
import { getChainDateInt, profileInteraction } from "../utils.js"
import {
  ANVIL_TEST_MNEMONIC,
  AZTEC_NODE_URL,
  L1_RPC_URL as CORE_L1_RPC_URL,
} from "@obsidion/core/constants"

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = AZTEC_NODE_URL
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e21
const MNEMONIC = ANVIL_TEST_MNEMONIC
const L1_RPC_URL = CORE_L1_RPC_URL.LOCAL
const SPONSOR_ZK_SIGNATURE =
  "fee_entrypoint_sponsor_zk([Field;115],[Field;500],Field,Field,Field,Field,[u8;64],u64,u16)"
const MAX_FEE = 1000000000000000000000n // 1e21 // this is just generic

const DEPLOYER_TPK_M_HASH = 0x0b195525a4994ce9450183069c8df8c590efbb875b15e710a5f5b74b9b25f2a5

// Paths to proof/vk from `node scripts/generate-cert-chain-proof.mjs full --prove` (bb output)
const PROOF_DIR = join(__dirname, "../../../../contracts/circuits/app_attest_chain/target/proof")
const VK_DIR = join(__dirname, "../../../../contracts/circuits/app_attest_chain/target/vk")
const CERT_CHAIN_FIXTURE = join(
  __dirname,
  "../../../../sdk/test/fixtures/cert-chain/cert-chain-valid_dev.json",
)
const REGENERATE_CERT_CHAIN_PROOF_COMMAND =
  "pnpm --prefix packages/sdk exec node scripts/app-attest/generate-cert-chain-proof.mjs --prove"
const CONFIG_UPDATE_DELAY_SECONDS = 3600

// Deterministic Grumpkin seed (must match generate-cert-chain-fixtures.mjs)
const GRUMPKIN_SEED = Buffer.from([
  0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
  0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xa0, 0xb0,
])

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
 * Load recursive proof public inputs.
 */
function loadPublicInputs(): Fr[] {
  const publicInputsPath = join(PROOF_DIR, "public_inputs.json")
  const publicInputsJson = JSON.parse(readFileSync(publicInputsPath, "utf-8"))
  const publicInputs = (publicInputsJson.public_inputs as string[]).map((input) =>
    Fr.fromHexString(input),
  )

  if (publicInputs.length !== 4) {
    throw new Error(
      `Stale App Attest cert-chain proof at ${publicInputsPath}: expected 4 public inputs ` +
        `[grumpkin_pk_x, grumpkin_pk_y, root_ca_hash, tpk_m_hash], got ${publicInputs.length}. ` +
        `Regenerate it with: ${REGENERATE_CERT_CHAIN_PROOF_COMMAND}`,
    )
  }

  return publicInputs
}

/**
 * Load the Grumpkin keypair from the deterministic seed.
 * The Grumpkin pubkey is embedded in client_data and bound to the attestation via nonce.
 */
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

/**
 * Compute the Poseidon2 vkey hash matching the contract's VKEY_HASH_SEP = 115.
 */
async function computeVkeyHash(vkey: Fr[]): Promise<Fr> {
  return poseidon2Hash(vkey)
}

/**
 * Compute the root CA hash matching the circuit's logic:
 * pack each 48-byte P-384 coordinate into (hi: 31 bytes, lo: 17 bytes),
 * then poseidon2Hash([x_hi, x_lo, y_hi, y_lo]).
 * Noir's Poseidon2::hash(arr, 4) uses 4 as the message length, not a domain separator.
 */
async function computeRootCaHash(rootKeyX: number[], rootKeyY: number[]): Promise<Fr> {
  const pack48 = (bytes: number[]): [bigint, bigint] => {
    let hi = 0n
    for (let i = 0; i < 31; i++) hi = hi * 256n + BigInt(bytes[i])
    let lo = 0n
    for (let i = 31; i < 48; i++) lo = lo * 256n + BigInt(bytes[i])
    return [hi, lo]
  }
  const [xHi, xLo] = pack48(rootKeyX)
  const [yHi, yLo] = pack48(rootKeyY)
  return poseidon2Hash([xHi, xLo, yHi, yLo])
}

// Load ObsidionFPC artifact
async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../../contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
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
  let fpcContract: ObsidionFPCContract
  let tokenContract: any
  let sponsoredFeePaymentMethod: any

  // Cert chain proof artifacts
  let certChainVkey: Fr[]
  let certChainProof: Fr[]
  let certChainPublicInputs: Fr[]
  let grumpkinPkX: Fr
  let grumpkinPkY: Fr
  let grumpkinPrivKey: GrumpkinScalar
  let schnorr: Schnorr
  let tpkMHash: Fr
  let rootCaHash: Fr

  beforeAll(async () => {
    // Load cert chain fixture and derive keys
    const fixture = JSON.parse(readFileSync(CERT_CHAIN_FIXTURE, "utf-8"))
    certChainVkey = loadVkey()
    certChainProof = loadProof()

    expect(certChainVkey.length).toBe(115)
    expect(certChainProof.length).toBe(500)

    const derived = await loadGrumpkinKey()
    grumpkinPrivKey = derived.privateKey
    grumpkinPkX = derived.publicKeyX
    grumpkinPkY = derived.publicKeyY
    schnorr = derived.schnorr

    // Verify loaded key matches proof public outputs
    certChainPublicInputs = loadPublicInputs()
    expect(grumpkinPkX.toString()).toBe(certChainPublicInputs[0]!.toString())
    expect(grumpkinPkY.toString()).toBe(certChainPublicInputs[1]!.toString())
    console.log("Grumpkin key loaded and verified against proof outputs")

    // Compute root CA hash from fixture root key (matches circuit's pack_48_bytes + Poseidon2)
    const computedRootCaHash = await computeRootCaHash(
      fixture.apple_root_key_x as number[],
      fixture.apple_root_key_y as number[],
    )
    rootCaHash = certChainPublicInputs[2]!
    tpkMHash = certChainPublicInputs[3]!
    expect(rootCaHash.toString()).toBe(computedRootCaHash.toString())
    expect(tpkMHash.toString()).toBe(Fr.fromHexString(fixture.expected_tpk_m_hash).toString())
    console.log("Root CA hash:", rootCaHash.toString())
    console.log("TPK_M hash:", tpkMHash.toString())

    // --- Setup Aztec sandbox ---
    const node = createAztecNodeClient(SANDBOX_URL)
    wallet = await ObsidionWalletTest.create(node)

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
    console.log("Deployer account:", deployerAccount.getAddress().toString())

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

    // Deploy ObsidionFPC with derived keys (SinglePrivateImmutable requires contract keys)
    const fpcArtifact = await getObsidionFPCArtifact()
    const fpcSecret = Fr.random()
    const fpcDerivedKeys = await deriveKeys(fpcSecret)

    console.log("Deploying ObsidionFPC...")
    const deployment = ObsidionFPCContract.deploy(
      wallet,
      fpcArtifact,
      deployerAccount.getAddress(),
      MAX_FEE,
      rootCaHash,
      vkeyHash,
      { publicKeys: fpcDerivedKeys.publicKeys },
    )

    const deployResult = await deployment.send(deployOptions)
    fpcAddress = deployResult.contract.address
    console.log("ObsidionFPC deployed at:", fpcAddress.toString())

    // Register contract and keys with PXE
    const instance = await wallet.node.getContract(fpcAddress)
    await wallet.pxe.registerContract({
      instance: instance!,
      artifact: fpcArtifact,
    })
    await wallet.pxe.registerContractClass(fpcArtifact)

    const fpcPartialAddress = await computePartialAddress(instance!)
    await wallet.pxe.registerAccount(fpcSecret, fpcPartialAddress)

    fpcContract = ObsidionFPCContract.at(fpcAddress, fpcArtifact, wallet)

    // Fund ObsidionFPC with fee juice
    console.log("Bridging fee juice to ObsidionFPC...")
    const bridgeResult = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

    await sendEmptyTxs(wallet as unknown as ObsidionWallet, deployerAccount, 2)

    await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(bridgeResult.messageHash), {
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

    // Deploy test token
    const { contract: token } = await deployTestToken(
      //@ts-ignore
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
  })

  /**
   * Build a ZK fee payment method for a given date + txIndex.
   * Returns { paymentMethod, sendOptions } ready for send().
   */
  async function buildZkPaymentMethod(
    date: number,
    txIndex: number,
    opts: { tpkMHashOverride?: Fr; signedTpkMHashOverride?: Fr } = {},
  ) {
    const proofTpkMHash = opts.tpkMHashOverride ?? tpkMHash
    const signedTpkMHash = opts.signedTpkMHashOverride ?? proofTpkMHash

    // Sign the approval hash with the derived Grumpkin key
    const sponsorZkSelector = (await FunctionSelector.fromSignature(SPONSOR_ZK_SIGNATURE)).value
    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(date), BigInt(txIndex), signedTpkMHash],
      sponsorZkSelector,
    )

    const signature = await schnorr.constructSignature(approvalHash.toBuffer(), grumpkinPrivKey)
    const sigBytes = Array.from(signature.toBuffer())

    // Estimate gas
    const gasSettings = GasSettings.fallback({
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

    const billedGas = simResult.estimatedGas!.gasLimits.add(
      simResult.estimatedGas!.teardownGasLimits,
    )

    const paymentMethod = new ZKAppAttestFeePaymentMethod(
      fpcAddress,
      gasSettings,
      certChainVkey,
      certChainProof,
      grumpkinPkX,
      grumpkinPkY,
      rootCaHash,
      proofTpkMHash,
      sigBytes,
      date,
      txIndex,
    )

    const sendOptions: SendInteractionOptions = {
      from: deployerAccount.getAddress(),
      fee: { paymentMethod },
    }

    return { paymentMethod, sendOptions, interaction }
  }

  it("should send a ZK-sponsored transaction (txIndex=0)", async () => {
    const date = await getChainDateInt(wallet.node)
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
    const date = await getChainDateInt(wallet.node)
    const { sendOptions, interaction } = await buildZkPaymentMethod(date, 1)

    console.log("Sending ZK-sponsored tx (txIndex=1)...")
    const tx = await interaction.send(sendOptions)
    expect(tx).toBeDefined()

    console.log("ZK sponsor tx (txIndex=1) fee:", tx.receipt.transactionFee)
    console.log("ZK sponsor tx (txIndex=1) hash:", tx.receipt.txHash.toString())
  })

  it("should reject duplicate nullifier (same date + txIndex)", async () => {
    const date = await getChainDateInt(wallet.node)
    // txIndex=0 was already consumed by the first test — replaying should fail
    const { sendOptions } = await buildZkPaymentMethod(date, 0)

    const replayInteraction = tokenContract.methods.mint_to_private(
      deployerAccount.getAddress(),
      1n,
    )

    await expect(replayInteraction.send(sendOptions)).rejects.toThrow()
  })

  it("should reject txIndex >= MAX_DAILY_TX (txIndex=1001)", async () => {
    const date = await getChainDateInt(wallet.node)
    // The contract asserts tx_index < 20, so txIndex=20 should fail during simulation
    const { sendOptions } = await buildZkPaymentMethod(date, 1001)

    const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)

    await expect(interaction.send(sendOptions)).rejects.toThrow()
  })

  it("should reject an altered tpk_m_hash public input", async () => {
    const date = await getChainDateInt(wallet.node)
    const alteredTpkMHash = new Fr(tpkMHash.toBigInt() + 1n)
    const { sendOptions } = await buildZkPaymentMethod(date, 7, {
      tpkMHashOverride: alteredTpkMHash,
      signedTpkMHashOverride: alteredTpkMHash,
    })

    const interaction = tokenContract.methods.mint_to_private(deployerAccount.getAddress(), 1n)
    await expect(interaction.send(sendOptions)).rejects.toThrow()
  })

  // Config-consolidation behavior: the three former storage vars (max_fee, trusted vkey,
  // trusted root) now live in one DelayedPublicMutable<Config>. This exercises the new admin
  // model WITHOUT chain time-warp: the multi-field read-modify-write MERGE (the load-bearing
  // new logic) and the immediate-vs-delayed split are both observable on the *scheduled* value,
  // which is what the admin setters RMW. Actual post-delay activation is DelayedPublicMutable's
  // own (upstream-tested) property and would need time-warp past CONFIG_UPDATE_DELAY (3600s).
  it("merges admin config updates in one delay window and leaves the current value intact", async () => {
    // Decode helper: tuple getters return Fr for Field elements and bigint for u128; normalize
    // both to bigint so comparisons don't depend on the exact decoded representation.
    const big = (v: any): bigint =>
      typeof v === "bigint"
        ? v
        : typeof v?.toBigInt === "function"
          ? v.toBigInt()
          : BigInt(v.toString())
    const from = deployerAccount.getAddress()
    const vkeyHash = await computeVkeyHash(certChainVkey)

    // Bootstrapped current config == deploy-time trusted pair + MAX_FEE.
    const cur = (await fpcContract.methods.get_config().simulate({ from })).result
    expect(big(cur[0])).toBe(MAX_FEE)
    expect(big(cur[1])).toBe(big(vkeyHash))
    expect(big(cur[2])).toBe(big(rootCaHash))

    const fpcOptions: SendInteractionOptions = {
      from,
      fee: { paymentMethod: sponsoredFeePaymentMethod },
      additionalScopes: [fpcAddress],
    }

    // Two DIFFERENT admin updates inside one CONFIG_UPDATE_DELAY window. Each RMWs the
    // SCHEDULED config, so the second (root) must NOT drop the first (max_fee).
    const newMaxFee = MAX_FEE + 4242n
    const newRoot = new Fr(rootCaHash.toBigInt() + 1n)
    await fpcContract.methods.set_max_fee(newMaxFee).send(fpcOptions)
    await fpcContract.methods.set_trusted_root(newRoot).send(fpcOptions)

    // The scheduled (pending) config carries BOTH changes; the untouched vkey is preserved.
    const sched = (await fpcContract.methods.get_config_scheduled().simulate({ from })).result
    expect(big(sched[0])).toBe(newMaxFee) // first update survived the second
    expect(big(sched[2])).toBe(newRoot.toBigInt()) // second update applied
    expect(big(sched[1])).toBe(big(vkeyHash)) // untouched field preserved

    // CURRENT config is unchanged until the 3600s delay elapses: the original root is still
    // trusted, the new one is not, and a sponsored tx still settles against the original pair.
    expect((await fpcContract.methods.get_root_trusted(rootCaHash).simulate({ from })).result).toBe(
      true,
    )
    expect((await fpcContract.methods.get_root_trusted(newRoot).simulate({ from })).result).toBe(
      false,
    )

    const date = await getChainDateInt(wallet.node)
    const { sendOptions, interaction } = await buildZkPaymentMethod(date, 9)
    await expect(interaction.send(sendOptions)).resolves.toBeDefined()
  })
})
