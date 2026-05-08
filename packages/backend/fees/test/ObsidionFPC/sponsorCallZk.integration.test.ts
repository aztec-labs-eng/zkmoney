/**
 * Integration test: sponsor_call_zk (top-of-stack dispatch)
 *
 * The FPC sits at the top of the call stack, verifies the ZK app attest proof,
 * pays fees, and dispatches the user's function call internally.
 * No account entrypoint is involved — uses `from: NO_FROM`.
 *
 * Requires a running Aztec sandbox (`aztec start --sandbox`) + Anvil (`anvil`).
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount, NO_FROM } from "@aztec/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { L1_CHAIN_ID, getSponsoredFeePaymentMethod, getSponsoredFPCInstance } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { FunctionCall } from "@aztec/stdlib/abi"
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
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import { deriveKeys } from "@aztec/stdlib/keys"
import { computePartialAddress } from "@aztec/stdlib/contract"
import { ExecutionPayload } from "@aztec/stdlib/tx"
import { ObsidionWalletTest } from "@obsidion/sdk/test"
import { ObsidionFPCContract } from "../../../../contracts/src/artifacts/ObsidionFPC.js"
import {
  sendEmptyTxs,
  ObsidionWallet,
  buildNoirFunctionCall,
  buildExtraHashedArgs,
  calibrateObsidionFPC,
} from "@obsidion/sdk"
import { deployTestToken } from "../../../../sdk/test/utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "../../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { ObsidionAccount } from "../../../../sdk/src/obsidion/alpha/account/ObsidionAccount.js"
import { getChainDateInt } from "../utils.js"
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
const MAX_FEE = 1000000000000000000000n // 1e21

const PROOF_DIR = join(__dirname, "../../../../contracts/circuits/app_attest_chain/target/proof")
const VK_DIR = join(__dirname, "../../../../contracts/circuits/app_attest_chain/target/vk")
const CERT_CHAIN_FIXTURE = join(
  __dirname,
  "../../../../sdk/test/fixtures/cert-chain/cert-chain-valid_dev.json",
)

const GRUMPKIN_SEED = Buffer.from([
  0xde, 0xad, 0xbe, 0xef, 0xca, 0xfe, 0xba, 0xbe, 0x01, 0x23, 0x45, 0x67, 0x89, 0xab, 0xcd, 0xef,
  0xfe, 0xdc, 0xba, 0x98, 0x76, 0x54, 0x32, 0x10, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f, 0xa0, 0xb0,
])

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

function loadPublicInputs(): Fr[] {
  const publicInputsPath = join(PROOF_DIR, "public_inputs.json")
  const publicInputsJson = JSON.parse(readFileSync(publicInputsPath, "utf-8"))
  const publicInputs = (publicInputsJson.public_inputs as string[]).map((input) =>
    Fr.fromHexString(input),
  )
  if (publicInputs.length !== 4) {
    throw new Error(`Expected 4 public inputs, got ${publicInputs.length}. Regenerate proof/vk.`)
  }
  return publicInputs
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
  return poseidon2Hash(vkey)
}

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

async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../../contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

describe("Sponsor Call ZK Integration (top-of-stack dispatch)", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let fpcAddress: AztecAddress
  let fpcContract: ObsidionFPCContract
  let tokenContract: any
  let sponsoredFeePaymentMethod: any

  // User account for authwit verification
  let userAccount: BaseAccount
  let userAddress: AztecAddress
  let recipientAddress: AztecAddress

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

  // sponsor_call_zk selector (extracted from compiled artifact)
  let sponsorCallZkSelector: number

  // Calibrated gas limits (measured via calibrate entrypoint)
  let calibratedGasLimits: { daGas: number; l2Gas: number }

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

    certChainPublicInputs = loadPublicInputs()
    expect(grumpkinPkX.toString()).toBe(certChainPublicInputs[0]!.toString())
    expect(grumpkinPkY.toString()).toBe(certChainPublicInputs[1]!.toString())
    console.log("Grumpkin key loaded and verified against proof outputs")

    const computedRootCaHash = await computeRootCaHash(
      fixture.apple_root_key_x as number[],
      fixture.apple_root_key_y as number[],
    )
    rootCaHash = certChainPublicInputs[2]!
    tpkMHash = certChainPublicInputs[3]!
    expect(rootCaHash.toString()).toBe(computedRootCaHash.toString())
    expect(tpkMHash.toString()).toBe(Fr.fromHexString(fixture.expected_tpk_m_hash).toString())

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
    userAccount = accounts[1]
    userAddress = userAccount.getAddress()
    recipientAddress = accounts[2].getAddress()

    await wallet.registerSender(deployerAccount.getAddress())
    await wallet.registerSender(userAddress)
    await wallet.registerSender(recipientAddress)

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

    // Deploy ObsidionFPC
    const vkeyHash = await computeVkeyHash(certChainVkey)
    const fpcArtifact = await getObsidionFPCArtifact()
    const fpcSecret = Fr.random()
    const fpcDerivedKeys = await deriveKeys(fpcSecret)

    console.log("Deploying ObsidionFPC...")
    const deployment = ObsidionFPCContract.deployWithPublicKeys(
      fpcDerivedKeys.publicKeys,
      wallet,
      fpcArtifact,
      deployerAccount.getAddress(),
      grumpkinPkX,
      grumpkinPkY,
      MAX_FEE,
      rootCaHash,
      vkeyHash,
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

    // Extract the sponsor_call_zk selector from the codegen'd contract
    sponsorCallZkSelector = (await fpcContract.methods.sponsor_call_zk.selector())
      .toField()
      .toNumber()
    console.log("sponsor_call_zk selector:", "0x" + sponsorCallZkSelector.toString(16))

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

    // Deploy test token and mint to user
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

    // Mint tokens to the user
    await tokenContract.methods.mint_to_private(userAddress, 1000n).send(deployOptions)
    console.log("Minted 1000 tokens to user:", userAddress.toString())
  })

  /**
   * Build and send a sponsor_call_zk tx with all required attestation artifacts.
   * Uses pre-calibrated gas limits. Builds the ExecutionPayload manually with
   * feePayer=fpcAddress so the wallet doesn't auto-inject a second fee call.
   */
  async function sendSponsorCallZk(
    sponsoredCall: FunctionCall,
    date: number,
    txIndex: number,
    gasLimits: { daGas: number; l2Gas: number },
  ) {
    const noirCall = await buildNoirFunctionCall(sponsoredCall)

    const approvalHash = await poseidon2HashWithSeparator(
      [BigInt(date), BigInt(txIndex), tpkMHash],
      sponsorCallZkSelector,
    )
    const signature = await schnorr.constructSignature(approvalHash.toBuffer(), grumpkinPrivKey)
    const sigBytes = Array.from(signature.toBuffer())

    const authWit = await wallet.createAuthWit(userAddress, {
      caller: fpcAddress,
      call: sponsoredCall,
    })

    const gasSettings = GasSettings.fallback({
      gasLimits: new Gas(gasLimits.daGas, gasLimits.l2Gas),
      maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
    })

    const interaction = fpcContract.methods
      .sponsor_call_zk(
        noirCall,
        userAddress,
        certChainVkey,
        certChainProof,
        grumpkinPkX,
        grumpkinPkY,
        rootCaHash,
        tpkMHash,
        sigBytes,
        date,
        txIndex,
      )
      .with({
        authWitnesses: [authWit],
        extraHashedArgs: await buildExtraHashedArgs(sponsoredCall),
      })

    const payload = await interaction.request()
    const payloadWithFeePayer = new ExecutionPayload(
      payload.calls,
      payload.authWitnesses,
      payload.capsules,
      payload.extraHashedArgs,
      fpcAddress,
    )

    return wallet.sendTx(payloadWithFeePayer, {
      from: NO_FROM,
      additionalScopes: [userAddress, fpcAddress],
      fee: { gasSettings },
    })
  }

  it("should calibrate gas for a sponsored private transfer", async () => {
    const sampleCall = await tokenContract.methods
      .transfer_private_to_private(userAddress, recipientAddress, 10n, 0)
      .getFunctionCall()

    console.log("Calibrating gas for sponsor_call_zk...")
    calibratedGasLimits = await calibrateObsidionFPC({
      fpcContract,
      wallet,
      sampleCall,
      userAddress,
      operatorAddress: deployerAccount.getAddress(),
      fpcAddress,
    })
    console.log("Calibrated gas:", calibratedGasLimits)
    expect(calibratedGasLimits.daGas).toBeGreaterThan(0)
    expect(calibratedGasLimits.l2Gas).toBeGreaterThan(0)
  })

  it("should sponsor a private token transfer via sponsor_call_zk", async () => {
    const date = await getChainDateInt(wallet.node)

    const sponsoredCall = await tokenContract.methods
      .transfer_private_to_private(userAddress, recipientAddress, 10n, 0)
      .getFunctionCall()

    console.log("Sending sponsor_call_zk tx (txIndex=0)...")
    const tx = await sendSponsorCallZk(sponsoredCall, date, 0, calibratedGasLimits)
    expect(tx).toBeDefined()

    console.log("sponsor_call_zk tx fee:", tx.receipt.transactionFee)
    console.log("sponsor_call_zk tx hash:", tx.receipt.txHash.toString())

    const { result: recipientBalance } = await tokenContract.methods
      .balance_of_private(recipientAddress)
      .simulate({ from: recipientAddress })
    console.log("Recipient balance:", recipientBalance)
    expect(recipientBalance).toBe(10n)
  })

  it("should reject replay (same date + txIndex)", async () => {
    const date = await getChainDateInt(wallet.node)

    const sponsoredCall = await tokenContract.methods
      .transfer_private_to_private(userAddress, recipientAddress, 5n, 0)
      .getFunctionCall()

    await expect(
      sendSponsorCallZk(sponsoredCall, date, 0, calibratedGasLimits),
    ).rejects.toThrow()
    console.log("Replay correctly rejected")
  })

  it("should send a second sponsored tx with different txIndex", async () => {
    const date = await getChainDateInt(wallet.node)

    const sponsoredCall = await tokenContract.methods
      .transfer_private_to_private(userAddress, recipientAddress, 5n, 0)
      .getFunctionCall()

    console.log("Sending sponsor_call_zk tx (txIndex=1)...")
    const tx = await sendSponsorCallZk(sponsoredCall, date, 1, calibratedGasLimits)
    expect(tx).toBeDefined()
    console.log("sponsor_call_zk tx (txIndex=1) hash:", tx.receipt.txHash.toString())

    const { result: recipientBalance } = await tokenContract.methods
      .balance_of_private(recipientAddress)
      .simulate({ from: recipientAddress })
    console.log("Recipient balance after 2nd transfer:", recipientBalance)
    expect(recipientBalance).toBe(15n)
  })

  // ============================================================================
  // Alpha ECDSA K256 account tests
  // ============================================================================

  describe("with alpha ECDSA K256 account", () => {
    let alphaAccount: ObsidionAccount
    let alphaAuthProvider: EcdsaK256AlphaAuthProvider
    let alphaUserAddress: AztecAddress
    let alphaCalibrated: { daGas: number; l2Gas: number }

    beforeAll(async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      alphaAuthProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      const alphaSecretKey = Fr.random()
      alphaAccount = await wallet.createObsidionAccount(alphaSecretKey, alphaAuthProvider)
      alphaUserAddress = alphaAccount.getAddress()

      await wallet.registerSender(alphaUserAddress)

      console.log("Alpha account created:", alphaUserAddress.toString())

      await tokenContract.methods.mint_to_private(alphaUserAddress, 1000n).send(deployOptions)
      console.log("Minted 1000 tokens to alpha account")

      // Initialize the alpha account (first tx goes through entrypoint_setup)
      console.log("Initializing alpha account via first tx...")
      await tokenContract.methods
        .transfer_private_to_private(alphaUserAddress, recipientAddress, 1n, 0)
        .send({ from: alphaUserAddress })
      console.log("Alpha account initialized")
    })

    async function sendSponsorCallZkAlpha(
      sponsoredCall: FunctionCall,
      date: number,
      txIndex: number,
      gasLimits: { daGas: number; l2Gas: number },
    ) {
      const noirCall = await buildNoirFunctionCall(sponsoredCall)

      const approvalHash = await poseidon2HashWithSeparator(
        [BigInt(date), BigInt(txIndex), tpkMHash],
        sponsorCallZkSelector,
      )
      const signature = await schnorr.constructSignature(approvalHash.toBuffer(), grumpkinPrivKey)
      const sigBytes = Array.from(signature.toBuffer())

      const requestHash = await computeAuthWitMessageHash(
        { caller: fpcAddress, call: sponsoredCall },
        { chainId: alphaAccount.getChainId(), version: alphaAccount.getVersion() },
      )
      const authWit = await alphaAuthProvider.createAuthWit(requestHash)

      const gasSettings = GasSettings.fallback({
        gasLimits: new Gas(gasLimits.daGas, gasLimits.l2Gas),
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })

      const interaction = fpcContract.methods
        .sponsor_call_zk(
          noirCall,
          alphaUserAddress,
          certChainVkey,
          certChainProof,
          grumpkinPkX,
          grumpkinPkY,
          rootCaHash,
          tpkMHash,
          sigBytes,
          date,
          txIndex,
        )
        .with({
          authWitnesses: [authWit],
          extraHashedArgs: await buildExtraHashedArgs(sponsoredCall),
        })

      const payload = await interaction.request()
      const payloadWithFeePayer = new ExecutionPayload(
        payload.calls,
        payload.authWitnesses,
        payload.capsules,
        payload.extraHashedArgs,
        fpcAddress,
      )

      return wallet.sendTx(payloadWithFeePayer, {
        from: NO_FROM,
        additionalScopes: [alphaUserAddress, fpcAddress],
        fee: { gasSettings },
      })
    }

    it("should calibrate gas for alpha account sponsored transfer", async () => {
      const sampleCall = await tokenContract.methods
        .transfer_private_to_private(alphaUserAddress, recipientAddress, 10n, 0)
        .getFunctionCall()

      console.log("Calibrating gas for alpha account sponsor_call_zk...")
      alphaCalibrated = await calibrateObsidionFPC({
        fpcContract,
        wallet,
        sampleCall,
        userAddress: alphaUserAddress,
        operatorAddress: deployerAccount.getAddress(),
        fpcAddress,
      })
      console.log("Alpha calibrated gas:", alphaCalibrated)
      expect(alphaCalibrated.daGas).toBeGreaterThan(0)
      expect(alphaCalibrated.l2Gas).toBeGreaterThan(0)
    })

    it("should sponsor a private token transfer via alpha account", async () => {
      const date = await getChainDateInt(wallet.node)

      const sponsoredCall = await tokenContract.methods
        .transfer_private_to_private(alphaUserAddress, recipientAddress, 10n, 0)
        .getFunctionCall()

      console.log("Sending sponsor_call_zk tx with alpha account...")
      const tx = await sendSponsorCallZkAlpha(sponsoredCall, date, 0, alphaCalibrated)
      expect(tx).toBeDefined()
      console.log("Alpha sponsor_call_zk tx hash:", tx.receipt.txHash.toString())

      // Schnorr tests sent 15n + alpha init sent 1n + this transfer sends 10n = 26n
      const { result: recipientBalance } = await tokenContract.methods
        .balance_of_private(recipientAddress)
        .simulate({ from: recipientAddress })
      console.log("Recipient balance after alpha transfer:", recipientBalance)
      expect(recipientBalance).toBe(26n)
    })

    it("should reject replay with alpha account (same date + txIndex)", async () => {
      const date = await getChainDateInt(wallet.node)

      const sponsoredCall = await tokenContract.methods
        .transfer_private_to_private(alphaUserAddress, recipientAddress, 5n, 0)
        .getFunctionCall()

      await expect(
        sendSponsorCallZkAlpha(sponsoredCall, date, 0, alphaCalibrated),
      ).rejects.toThrow()
      console.log("Alpha replay correctly rejected")
    })
  })
})
