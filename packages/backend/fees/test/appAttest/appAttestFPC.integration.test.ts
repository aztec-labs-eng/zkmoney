/**
 * Integration test for ObsidionFPC contract (sponsor flow) with L1 EnrollmentPortal.
 *
 * Full pipeline:
 * 1. Deploy EnrollmentPortal to Anvil
 * 2. Enroll user with P256 pubkey
 * 3. Deploy ObsidionFPC to Aztec sandbox
 * 4. Fund FPC with fee juice
 * 5. User simulates tx to get gas estimate
 * 6. User signs P256, backend verifies via L1 lookup, computes maxFee, Schnorr-signs
 * 7. User sends tx with FPC fee payment, contract verifies on-chain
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
import { createHash } from "crypto"
import { readFileSync } from "fs"
import { join, dirname } from "path"
import { fileURLToPath } from "url"
import { p256 } from "@noble/curves/p256"

import { ObsidionWalletTest } from "../../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { ObsidionFPCContract } from "../../../../aztec-contracts/src/artifacts/ObsidionFPC.js"
import { sendEmptyTxs } from "../../../../aztec-contracts/src/utils/helper.js"
import { deployTestToken } from "../../../../aztec-contracts/test/utils/helper.js"
import { EnrollmentPortalClient } from "../../src/appAttest/enrollmentPortalClient.js"
import { MergeFPCService, MergeSigner } from "../../src/ObsidionFPC/index.js"
import { getUtcDateInt } from "../../src/ObsidionFPC/ObsidionFPCService.js"
import { StaticPriceProvider } from "../../src/quoteService/priceProvider.js"
import type { SponsorResponse } from "../../src/ObsidionFPC/types.js"

import dotenv from "dotenv"
import { GasSettings } from "@aztec/stdlib/gas"
import { profileInteraction } from "../utils.js"
import { deriveKeys } from "@aztec/stdlib/keys"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
dotenv.config()

const __dirname = dirname(fileURLToPath(import.meta.url))

const SANDBOX_URL = "http://localhost:8080"
const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18
const SPONSOR_GAS_BUFFER_PERCENT = 10000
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

function hexToBuffer(hex: string): Buffer {
  const normalized = hex.startsWith("0x") || hex.startsWith("0X") ? hex.slice(2) : hex
  return Buffer.from(normalized, "hex")
}

function loadArtifact(path: string): { abi: any[]; bytecode: `0x${string}` } {
  const raw = JSON.parse(readFileSync(join(L1_BRIDGE_ROOT, path), "utf-8"))
  return { abi: raw.abi, bytecode: raw.bytecode.object as `0x${string}` }
}

// Load ObsidionFPC artifact
async function getObsidionFPCArtifact() {
  const artifactJson = await import(
    "../../../../aztec-contracts/src/artifacts/target/obsidion_fpc/obsidion_fpc-ObsidionFPC.json",
    { with: { type: "json" } }
  )
  return loadContractArtifact(artifactJson.default as unknown as NoirCompiledContract)
}

/**
 * Helper: build P256 signature over (userIdHash || tpkMHash || date || txIndex)
 */
function signP256Approval(
  p256PrivKey: Uint8Array,
  userIdHashHex: string,
  tpkMHashHex: string,
  date: number,
  txIndex: number,
): string {
  const preimage = Buffer.alloc(70)
  hexToBuffer(userIdHashHex).copy(preimage, 0)
  hexToBuffer(tpkMHashHex).copy(preimage, 32)
  preimage.writeUInt32BE(date, 64)
  preimage.writeUInt16BE(txIndex, 68)

  const hash = createHash("sha256").update(preimage).digest()
  const p256Sig = p256.sign(hash, p256PrivKey)
  return Buffer.from(p256Sig.toCompactRawBytes()).toString("hex")
}

/**
 * Helper: simulate a tx to estimate gas, then request a sponsor approval
 * and return the payment method + send options.
 */
async function simulateAndApprove(opts: {
  interaction: any
  from: AztecAddress
  wallet: ObsidionWalletTest
  sponsoredFeePaymentMethod: any
  fpcService: MergeFPCService
  fpcAddress: AztecAddress
  p256PrivKey: Uint8Array
  userIdHashHex: `0x${string}`
  tpkMHashHex: `0x${string}`
  date: number
  txIndex: number
}): Promise<{ sendOptions: SendInteractionOptions; approval: SponsorResponse }> {
  // 1. Simulate with sponsored fee to estimate gas
  const gasSettings = GasSettings.default({
    maxFeesPerGas: (await opts.wallet.node.getCurrentMinFees()).mul(1.5),
  })

  const simResult = await opts.interaction.simulate({
    from: opts.from,
    fee: {
      gasSettings,
      estimateGas: true,
      estimatedGasPadding: 0.1,
    },
  })

  console.log(
    "simResult:",
    JSON.stringify(simResult, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  )

  // 2. Compute gas estimate from simulation
  const billedGas = simResult.estimatedGas.gasLimits.add(simResult.estimatedGas.teardownGasLimits)
  const gasEstimate = billedGas.computeFee(gasSettings.maxFeesPerGas).toBigInt()
  console.log(
    "Gas estimate:",
    JSON.stringify(gasEstimate, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  )

  // 3. Sign P256 approval
  const p256SigHex = signP256Approval(
    opts.p256PrivKey,
    opts.userIdHashHex,
    opts.tpkMHashHex,
    opts.date,
    opts.txIndex,
  )

  // 4. Backend verifies P256, computes maxFee, Schnorr-signs
  const approval = await opts.fpcService.approveSponsor(
    opts.userIdHashHex,
    opts.tpkMHashHex,
    p256SigHex,
    gasEstimate,
    opts.date,
  )
  const expectedMaxFee = gasEstimate + (gasEstimate * BigInt(SPONSOR_GAS_BUFFER_PERCENT)) / 100n
  expect(BigInt(approval.maxFee)).toBe(expectedMaxFee)

  // 5. Build fee payment method from approval
  const paymentMethod = MergeFPCService.sponsorToPaymentMethod(
    approval,
    opts.fpcAddress,
    gasSettings,
  )

  // simulate again with the payment method
  const simResult2 = await opts.interaction.simulate({
    from: opts.from,
    fee: {
      paymentMethod,
      estimateGas: true,
    },
  })
  console.log(
    "simResult2:",
    JSON.stringify(simResult2, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  )
  // gas estimate from the payment method
  let gasEstimate2 = simResult2.estimatedGas.gasLimits.add(
    simResult2.estimatedGas.teardownGasLimits,
  )
  gasEstimate2 = gasEstimate2.computeFee(gasSettings.maxFeesPerGas).toBigInt()
  console.log(
    "gasEstimate2:",
    JSON.stringify(gasEstimate2, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
  )

  return {
    sendOptions: {
      from: opts.from,
      fee: { paymentMethod },
    },
    approval,
  }
}

describe("AppAttestFPC Integration Test", () => {
  let deployerAccount: BaseAccount
  let wallet: ObsidionWalletTest
  let deployOptions: SendInteractionOptions
  let feeJuiceContract: FeeJuiceContract
  let portalManager: L1FeeJuicePortalManager
  let fpcAddress: AztecAddress
  let tokenContract: Contract
  let recipientAccount: BaseAccount
  let sponsoredFeePaymentMethod: any

  // L1 enrollment state
  let enrollmentPortalAddress: `0x${string}`
  let enrollmentClient: EnrollmentPortalClient
  let fpcService: MergeFPCService

  // P256 test keypair
  let p256PrivKey: Uint8Array
  let p256PubKey: Uint8Array
  let lastApproval: SponsorResponse
  let userIdHashHex: `0x${string}`
  let tpkMHashHex: `0x${string}`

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
    const userIdDigest = createHash("sha256").update(p256PubKey).digest()
    userIdHashHex = Fr.fromBufferReduce(userIdDigest).toString() as `0x${string}`

    // Compute tpkMHash from the account's master tagging public key
    const keys = await deriveKeys(accountsData[0].secret)
    const tpkM = keys.publicKeys.masterTaggingPublicKey
    console.log("tpkM:", tpkM.x.toString(), tpkM.y.toString())

    tpkMHashHex = (await poseidon2Hash([tpkM.x, tpkM.y])).toString() as `0x${string}`
    console.log("tpkMHashHex:", tpkMHashHex)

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
        userIdHashHex,
        pubkeyX,
        pubkeyY,
        tpkMHashHex,
        "0x", // attestationData (unused in v1)
      ],
    })
    await publicClient.waitForTransactionReceipt({ hash: enrollHash })
    console.log("User enrolled on L1:", userIdHashHex)

    // Create EnrollmentPortalClient
    enrollmentClient = new EnrollmentPortalClient(publicClient as any, enrollmentPortalAddress)

    // Create MergeSigner and MergeFPCService
    const signer = new MergeSigner(BACKEND_PRIVATE_KEY_BYTES)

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

    portalManager = await L1FeeJuicePortalManager.new(
      wallet.node,
      l1Client,
      createLogger("FeeJuice"),
    )

    feeJuiceContract = FeeJuiceContract.at(
      (await wallet.node.getProtocolContractAddresses()).feeJuice,
      wallet,
    )

    // Deploy the ObsidionFPC contract
    const artifact = await getObsidionFPCArtifact()
    const pubKey = await signer.getPublicKey()
    const pubKeyX = Fr.fromBuffer(pubKey.x)
    const pubKeyY = Fr.fromBuffer(pubKey.y)

    console.log("Deploying ObsidionFPC...")
    console.log("  Backend pubkey x:", pubKeyX.toString())
    console.log("  Backend pubkey y:", pubKeyY.toString())

    const deployment = ObsidionFPCContract.deploy(
      wallet,
      artifact,
      deployerAccount.getAddress(),
      pubKeyX,
      pubKeyY,
      Fr.ZERO, // cert_chain_vkey_hash (not used in backend-based sponsor flow)
    )

    const deployResult = await deployment.send(deployOptions)
    fpcAddress = deployResult.contract.address

    console.log("ObsidionFPC deployed at:", fpcAddress.toString())

    // Register with PXE
    const instance = await wallet.node.getContract(fpcAddress)
    await wallet.pxe.registerContract({
      instance: instance!,
      artifact,
    })
    await wallet.pxe.registerContractClass(artifact)

    // Create MergeFPCService (priceProvider and feeBips only matter for quote flow)
    const dummyPriceProvider = new StaticPriceProvider(1n, 1n)
    fpcService = new MergeFPCService(
      signer,
      fpcAddress,
      dummyPriceProvider,
      0, // feeBips
      300, // validitySeconds
      enrollmentClient,
      SPONSOR_GAS_BUFFER_PERCENT, // gasBufferPercent
    )
  })

  describe("Fund ObsidionFPC", () => {
    it("should fund ObsidionFPC with fee juice", async () => {
      console.log("Bridging fee juice to ObsidionFPC...")

      const result = await portalManager.bridgeTokensPublic(fpcAddress, FEE_JUICE_AMOUNT, true)

      await sendEmptyTxs(wallet, deployerAccount, 2)

      await waitForL1ToL2MessageReady(wallet.node, Fr.fromHexString(result.messageHash), {
        timeoutSeconds: 120,
      })

      const claim = await feeJuiceContract.methods
        .claim(fpcAddress, result.claimAmount, result.claimSecret, result.messageLeafIndex)
        .send({ from: deployerAccount.getAddress() })

      expect(claim).toBeDefined()

      const balance = await feeJuiceContract.methods
        .balance_of_public(fpcAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log(
        "ObsidionFPC fee juice balance:",
        JSON.stringify(balance, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
      )
      expect(balance.result).toBe(FEE_JUICE_AMOUNT)
    })
  })

  describe("Full Pipeline: P256 → L1 Lookup → Schnorr → FPC", () => {
    it("should deploy a token using sponsored fee", async () => {
      // Deploy with sponsored fee (bootstrapping — FPC not needed here)
      const { contract: token } = await deployTestToken(
        wallet,
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        deployerAccount.getAddress(),
        BigInt(0),
        undefined,
        "App Attest Test Token",
        "AATT",
        18n,
        deployOptions, // use sponsored fee for deploy
      )
      tokenContract = token

      expect(token.address).toBeDefined()
      console.log("Token deployed:", token.address.toString())
    })

    it("should mint tokens using sponsor fee payment", async () => {
      const date = getUtcDateInt()
      const txIndex = 0 // first call to rate limiter

      const interaction = tokenContract.methods.mint_to_private(
        deployerAccount.getAddress(),
        1000000000000000000n,
      )

      const { sendOptions, approval } = await simulateAndApprove({
        interaction,
        from: deployerAccount.getAddress(),
        wallet,
        sponsoredFeePaymentMethod,
        fpcService,
        fpcAddress,
        p256PrivKey,
        userIdHashHex,
        tpkMHashHex,
        date,
        txIndex,
      })

      expect(approval.txIndex).toBe(0)
      console.log("Minting with sponsor fee, maxFee:", approval.maxFee)

      await profileInteraction(interaction, sendOptions)
      const tx = await interaction.send(sendOptions)
      console.log("tx fee:", tx.receipt.transactionFee)
      console.log(
        "tx:",
        JSON.stringify(tx, (_, v) => (typeof v === "bigint" ? v.toString() : v)),
      )

      const balance = await tokenContract.methods
        .balance_of_private(deployerAccount.getAddress())
        .simulate({ from: deployerAccount.getAddress() })
      expect(balance.result).toBe(1000000000000000000n)
    })

    it.skip("should transfer tokens using sponsor fee payment (txIndex=1)", async () => {
      const date = getUtcDateInt()
      const txIndex = 1

      const TRANSFER_AMOUNT = 1000000n

      const interaction = tokenContract.methods.transfer_private_to_private(
        deployerAccount.getAddress(),
        recipientAccount.getAddress(),
        TRANSFER_AMOUNT,
        0,
      )

      const { sendOptions, approval } = await simulateAndApprove({
        interaction,
        from: deployerAccount.getAddress(),
        wallet,
        sponsoredFeePaymentMethod,
        fpcService,
        fpcAddress,
        p256PrivKey,
        userIdHashHex,
        tpkMHashHex,
        date,
        txIndex,
      })

      expect(approval.txIndex).toBe(1)
      lastApproval = approval
      console.log("Transfer with sponsor fee, maxFee:", approval.maxFee)

      await profileInteraction(interaction, sendOptions)
      await interaction.send(sendOptions)

      const balance = await tokenContract.methods
        .balance_of_private(recipientAccount.getAddress())
        .simulate({ from: recipientAccount.getAddress() })
      expect(balance).toBe(TRANSFER_AMOUNT)
    })

    it.skip("should reject a replayed approval (duplicate nullifier)", async () => {
      // Reuse the same approval from the previous test — same signature, date, txIndex, userIdHash
      const gasSettings = GasSettings.default({
        maxFeesPerGas: (await wallet.node.getCurrentMinFees()).mul(1.5),
      })
      const paymentMethod = MergeFPCService.sponsorToPaymentMethod(
        lastApproval,
        fpcAddress,
        gasSettings,
      )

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

    it.skip("should verify fee juice was consumed", async () => {
      const balance = await feeJuiceContract.methods
        .balance_of_public(fpcAddress)
        .simulate({ from: deployerAccount.getAddress() })

      console.log("ObsidionFPC fee juice after txs:", balance.toString())
      expect(balance).toBeLessThan(FEE_JUICE_AMOUNT)
    })
  })
})
