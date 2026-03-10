/**
 * Integration test for AppAttestFPC contract with L1 EnrollmentPortal.
 *
 * Full pipeline:
 * 1. Deploy EnrollmentPortal to Anvil
 * 2. Enroll user with P256 pubkey
 * 3. Deploy AppAttestFPC to Aztec sandbox
 * 4. Fund FPC with fee juice
 * 5. User signs P256, backend verifies via L1 lookup, Schnorr-signs, FPC verifies on-chain
 *
 * Requires a running Aztec sandbox + Anvil.
 */

import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { L1_CHAIN_ID, getSponsoredFeePaymentMethod, getSponsoredFPCInstance } from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { Contract, SendInteractionOptions } from "@aztec/aztec.js/contracts"
import { ContractArtifact, loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { Fr } from "@aztec/aztec.js/fields"
import { L1FeeJuicePortalManager } from "@aztec/aztec.js/ethereum"
import { createExtendedL1Client } from "@aztec/ethereum/client"
import { createEthereumChain } from "@aztec/ethereum/chain"
import { mnemonicToAccount } from "viem/accounts"
import { createPublicClient, createWalletClient, http } from "viem"
import { foundry } from "viem/chains"
import { createLogger } from "@aztec/foundation/log"
import { waitForL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { createHash, randomBytes } from "crypto"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { p256 } from "@noble/curves/p256"

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ContractService } from "../../../../aztec-contracts/src/services/contractService/ContractService.js"
import { AppAttestFeePaymentMethod } from "../../../../aztec-contracts/src/feePaymentMethod/app_attest_fee_payment_method.js"
import { AppAttestFPCContract } from "../../../../aztec-contracts/src/artifacts/AppAttestFPC.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { ApprovalSigner } from "../../src/appAttest/approvalSigner.js"
import { AppAttestService } from "../../src/appAttest/appAttestService.js"
import { EnrollmentPortalClient } from "../../src/appAttest/enrollmentPortalClient.js"
import type { ApproveResponse } from "../../src/appAttest/types.js"

import dotenv from "dotenv"
import { GasSettings } from "@aztec/stdlib/gas"
import { profileInteraction } from "../utils.js"
import { deriveKeys } from "@aztec/stdlib/keys"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18
const MNEMONIC = "test test test test test test test test test test test junk"
const L1_RPC_URL = "http://localhost:8545"

// Deterministic test private key (same as fixture generator)
const BACKEND_PRIVATE_KEY_BYTES = Buffer.from([
  0x0b, 0x9b, 0x3a, 0xde, 0xe6, 0xb3, 0xd8, 0x1b, 0x28, 0xa0, 0x88, 0x6b, 0x2a, 0x84, 0x15, 0xc7,
  0xda, 0x31, 0x29, 0x1a, 0x5e, 0x96, 0xbb, 0x7a, 0x56, 0x63, 0x9e, 0x17, 0x7d, 0x30, 0x1b, 0xeb,
])

const ANVIL_ACCOUNT = mnemonicToAccount(MNEMONIC, { addressIndex: 0 })

// Load Forge artifacts
const L1_BRIDGE_ROOT = join(__dirname, "..", "..", "..", "..", "l1-bridge")

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

// Load AppAttestFPC artifact
async function getAppAttestFPCArtifact() {
  const artifactJson = await import(
    "../../../../aztec-contracts/src/artifacts/target/app_attest_fpc/app_attest_fpc-AppAttestFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

/**
 * Convert an ApproveResponse into an AppAttestFeePaymentMethod.
 */
function approvalToPaymentMethod(
  approval: ApproveResponse,
  fpcAddress: AztecAddress,
  gasSettings: GasSettings,
): AppAttestFeePaymentMethod {
  const signatureBytes = Array.from(Buffer.from(approval.signature, "base64"))
  const userIdHashBytes = Array.from(Buffer.from(approval.userIdHash, "hex"))
  return new AppAttestFeePaymentMethod(
    fpcAddress,
    gasSettings,
    signatureBytes,
    approval.validUntil,
    approval.txIndex,
    userIdHashBytes,
  )
}

describe("AppAttestFPC Integration Test", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let portalManager: L1FeeJuicePortalManager
  let signer: ApprovalSigner
  let appAttestFPCAddress: AztecAddress
  let tokenArtifact: ContractArtifact
  let tokenContract: Contract
  let recipientAccount: BaseAccount

  // L1 enrollment state
  let enrollmentPortalAddress: `0x${string}`
  let enrollmentClient: EnrollmentPortalClient
  let appAttestService: AppAttestService

  // P256 test keypair
  let p256PrivKey: Uint8Array
  let p256PubKey: Uint8Array
  let lastApproval: ApproveResponse
  let userIdHashHex: string
  let tpkMHashHex: string

  beforeAll(async () => {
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
    recipientAccount = accounts[1]

    // Generate test P256 keypair
    p256PrivKey = p256.utils.randomPrivateKey()
    p256PubKey = p256.getPublicKey(p256PrivKey, false) // uncompressed 65 bytes

    // Compute userIdHash = SHA256(uncompressed pubkey)
    userIdHashHex = createHash("sha256").update(p256PubKey).digest("hex")

    // Use a random tpkMHash for testing
    // get the tagging public key from the account
    const keys = await deriveKeys(accountsData[0].secret)
    const tpkM = keys.publicKeys.masterTaggingPublicKey
    console.log("tpkM:", tpkM.x.toString(), tpkM.y.toString())

    tpkMHashHex = (await poseidon2Hash([tpkM.x, tpkM.y])).toBuffer().toString("hex")
    console.log("tpkMHashHex:", tpkMHashHex)

    //tpkM [u8 ; 32]
    const tpkMBytes = tpkM.toBuffer()
    console.log("tpkMBytes:", tpkMBytes)

    // --- Deploy EnrollmentPortal to Anvil ---
    const publicClient = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const walletClient = createWalletClient({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const EnrollmentPortal = loadArtifact("out/EnrollmentPortal.sol/EnrollmentPortal.json")

    const deployHash = await walletClient.deployContract({
      account: ANVIL_ACCOUNT,
      chain: foundry,
      abi: EnrollmentPortal.abi,
      bytecode: EnrollmentPortal.bytecode,
      args: [ANVIL_ACCOUNT.address],
    })
    const deployReceipt = await publicClient.waitForTransactionReceipt({ hash: deployHash })
    enrollmentPortalAddress = deployReceipt.contractAddress!
    console.log("EnrollmentPortal deployed at:", enrollmentPortalAddress)

    // Enroll the test user
    const pubkeyX = `0x${Buffer.from(p256PubKey.slice(1, 33)).toString("hex")}` as `0x${string}`
    const pubkeyY = `0x${Buffer.from(p256PubKey.slice(33, 65)).toString("hex")}` as `0x${string}`

    const enrollHash = await walletClient.writeContract({
      address: enrollmentPortalAddress,
      abi: EnrollmentPortal.abi,
      functionName: "enrollUser",
      args: [
        `0x${userIdHashHex}`,
        pubkeyX,
        pubkeyY,
        `0x${tpkMHashHex}`,
        "0x", // attestationData (unused in v1)
      ],
    })
    await publicClient.waitForTransactionReceipt({ hash: enrollHash })
    console.log("User enrolled on L1:", userIdHashHex)

    // Create EnrollmentPortalClient
    enrollmentClient = new EnrollmentPortalClient(publicClient as any, enrollmentPortalAddress)

    // Create AppAttestService with enrollment client
    signer = new ApprovalSigner(BACKEND_PRIVATE_KEY_BYTES)
    appAttestService = new AppAttestService(signer, enrollmentClient)

    // Register sponsored FPC for bootstrapping
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await wallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)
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

    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )
  })

  describe("Deploy AppAttestFPC", () => {
    it("should deploy AppAttestFPC with backend public key", async () => {
      const artifact = await getAppAttestFPCArtifact()
      const pubKey = await signer.getPublicKey()

      // Convert to Field-like values (hex strings)
      const pubKeyX = Fr.fromBuffer(pubKey.x)
      const pubKeyY = Fr.fromBuffer(pubKey.y)

      console.log("Deploying AppAttestFPC...")
      console.log("  Backend pubkey x:", pubKeyX.toString())
      console.log("  Backend pubkey y:", pubKeyY.toString())

      const deployment = AppAttestFPCContract.deploy(wallet, artifact, {
        x: pubKeyX,
        y: pubKeyY,
      })

      const contract = await deployment.send(deployOptions)
      appAttestFPCAddress = contract.address

      console.log("AppAttestFPC deployed at:", appAttestFPCAddress.toString())
      expect(appAttestFPCAddress).toBeDefined()

      // Register with PXE
      const instance = await wallet.node.getContract(appAttestFPCAddress)
      expect(instance).toBeDefined()

      await wallet.pxe.registerContract({
        instance: instance!,
        artifact,
      })
      await wallet.pxe.registerContractClass(artifact)
    })

    it("should fund AppAttestFPC with fee juice", async () => {
      console.log("Bridging fee juice to AppAttestFPC...")

      const result = await portalManager.bridgeTokensPublic(
        appAttestFPCAddress,
        FEE_JUICE_AMOUNT,
        true,
      )

      await sendEmptyTxs(wallet, deployerAccount, 2)

      await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(result.messageHash), {
        timeoutSeconds: 120,
        forPublicConsumption: true,
      })

      const claim = await feeJuiceContract.methods
        .claim(appAttestFPCAddress, result.claimAmount, result.claimSecret, result.messageLeafIndex)
        .send({ from: deployerAccount.getAddress() })

      expect(claim).toBeDefined()

      const balance = await feeJuiceContract.methods
        .balance_of_public(appAttestFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log("AppAttestFPC fee juice balance:", balance.toString())
      expect(balance).toBe(FEE_JUICE_AMOUNT)
    })
  })

  describe("Full Pipeline: P256 → L1 Lookup → Schnorr → FPC", () => {
    it("should pay for a transaction using P256-verified approval", async () => {
      // 1. User signs P256 over (userIdHash || tpkMHash || validUntil || txIndex)
      const validUntil = Math.floor(Date.now() / 1000) + 300
      let txIndex = 0

      const preimage = Buffer.alloc(74)
      Buffer.from(userIdHashHex, "hex").copy(preimage, 0)
      Buffer.from(tpkMHashHex, "hex").copy(preimage, 32)
      preimage.writeBigUInt64BE(BigInt(validUntil), 64)
      preimage.writeUInt16BE(txIndex, 72)

      const hash = createHash("sha256").update(preimage).digest()
      const p256Sig = p256.sign(hash, p256PrivKey)
      const p256SigHex = Buffer.from(p256Sig.toCompactRawBytes()).toString("hex")

      console.log("P256 signing: validUntil=%d, txIndex=%d", validUntil, txIndex)

      // 2. Backend verifies P256 via L1 lookup, then Schnorr-signs
      const approval = await appAttestService.approveTransaction(
        userIdHashHex,
        tpkMHashHex,
        p256SigHex,
        validUntil,
      )

      expect(approval.userIdHash).toBe(userIdHashHex)
      expect(approval.txIndex).toBe(0)

      // 3. Create fee payment method from approval
      const gasSettings = GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })
      const paymentMethod = approvalToPaymentMethod(approval, appAttestFPCAddress, gasSettings)

      // 4. Deploy a token using AppAttestFPC fee payment
      const sendOptions: SendInteractionOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      }

      console.log("Deploying test token with AppAttestFPC fee payment...")

      const { contract: token } = await deployTestToken(
        wallet,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        0n,
        undefined,
        "App Attest Test Token",
        "AATT",
        18n,
        sendOptions,
      )
      tokenContract = token

      expect(token.address).toBeDefined()
      console.log("Token deployed:", token.address.toString())

      // mint the tokens with a new tx index
      txIndex = 1
      const preimage2 = Buffer.alloc(74)
      Buffer.from(userIdHashHex, "hex").copy(preimage2, 0)
      Buffer.from(tpkMHashHex, "hex").copy(preimage2, 32)
      preimage2.writeBigUInt64BE(BigInt(validUntil), 64)
      preimage2.writeUInt16BE(txIndex, 72)

      const hash2 = createHash("sha256").update(preimage2).digest()
      const p256Sig2 = p256.sign(hash2, p256PrivKey)
      const p256SigHex2 = Buffer.from(p256Sig2.toCompactRawBytes()).toString("hex")

      const approval2 = await appAttestService.approveTransaction(
        userIdHashHex,
        tpkMHashHex,
        p256SigHex2,
        validUntil,
      )
      const paymentMethod2 = approvalToPaymentMethod(approval2, appAttestFPCAddress, gasSettings)

      const sendOptions2: SendInteractionOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod: paymentMethod2 },
      }

      const interaction2 = tokenContract.methods.mint_to_private(
        deployerAccount.getAddress(),
        1000000000000000000n,
      )
      await profileInteraction(interaction2, sendOptions2)
      await interaction2.send(sendOptions2)

      // balance of deployerAccount increase
      const balance2 = await tokenContract.methods
        .balance_of_private(deployerAccount.getAddress())
        .simulate({ from: deployerAccount.getAddress() })
      expect(balance2).toBe(1000000000000000000n)
    })

    it("should pay for a second transaction with txIndex=2", async () => {
      const validUntil = Math.floor(Date.now() / 1000) + 300
      const txIndex = 2

      const preimage = Buffer.alloc(74)
      Buffer.from(userIdHashHex, "hex").copy(preimage, 0)
      Buffer.from(tpkMHashHex, "hex").copy(preimage, 32)
      preimage.writeBigUInt64BE(BigInt(validUntil), 64)
      preimage.writeUInt16BE(txIndex, 72)

      const hash = createHash("sha256").update(preimage).digest()
      const p256Sig = p256.sign(hash, p256PrivKey)
      const p256SigHex = Buffer.from(p256Sig.toCompactRawBytes()).toString("hex")

      const approval = await appAttestService.approveTransaction(
        userIdHashHex,
        tpkMHashHex,
        p256SigHex,
        validUntil,
      )

      expect(approval.txIndex).toBe(2)
      lastApproval = approval

      const gasSettings = GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })
      const paymentMethod = approvalToPaymentMethod(approval, appAttestFPCAddress, gasSettings)

      const sendOptions: SendInteractionOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      }

      console.log("Second tx with txIndex=1...")
      const TRANSFER_AMOUNT = 1000000n

      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )
      await profileInteraction(interaction, sendOptions)

      await interaction.send(sendOptions)

      // balance of recipient increase
      const balance = await tokenContract.methods
        .balance_of_private(recipientAccount.getAddress())
        .simulate({ from: recipientAccount.getAddress() })
      expect(balance).toBe(TRANSFER_AMOUNT)
    })

    it("should reject a replayed approval (duplicate nullifier)", async () => {
      // Reuse the same approval from the previous test — same signature, date, txIndex, userIdHash
      const gasSettings = GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })
      const paymentMethod = approvalToPaymentMethod(lastApproval, appAttestFPCAddress, gasSettings)

      const sendOptions: SendInteractionOptions = {
        from: deployerAccount.getAddress(),
        fee: { paymentMethod },
      }

      // Replaying the same approval should fail — the nullifier was already emitted
      await expect(
        tokenContract.methods
          .transfer_private_to_private(
            deployerAccount.getAddress(),
            recipientAccount.getAddress(),
            1n,
            0,
          )
          .send(sendOptions),
      ).rejects.toThrow()
    })

    it("should verify fee juice was consumed", async () => {
      const balance = await feeJuiceContract.methods
        .balance_of_public(appAttestFPCAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log("AppAttestFPC fee juice after txs:", balance.toString())
      expect(balance).toBeLessThan(FEE_JUICE_AMOUNT)
    })
  })
})
