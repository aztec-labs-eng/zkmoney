/**
 * E2E Test: CREATE2 Stealth Public Claim Flow
 *
 * Tests the CREATE2 stealth deposit flow claiming to **public** L2 balance.
 * Unlike create2flow.test.ts, this skips ENS gateway/resolver and the relayer
 * HTTP server — it computes the deposit address directly and calls
 * bridgeService/sweepManager methods.
 *
 * Prerequisites:
 *   aztec start --local-network
 */

import { describe, it, expect, beforeAll } from "vitest"
import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr, GrumpkinScalar } from "@aztec/aztec.js/fields"
import { AztecAddress, CompleteAddress } from "@aztec/aztec.js/addresses"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { BaseAccount } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deriveKeys } from "@aztec/aztec.js/keys"
import { computeAddress, deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"
import { SingleKeyAccountContract } from "@aztec/accounts/single_key"

import { deployTestToken } from "../../../aztec-contracts/test/utils/helper.js"

import {
  deployBridgeContracts,
  initializePortal,
  mintTestTokens,
  deriveStealthKeys,
  deriveRefundBaseKeys,
  extractViewingKeyNode,
  generateStealthDeposit,
  generateDeterministicRefundAddress,
  computeSalt,
  computeDepositAddress,
  loadStealthDepositBytecode,
} from "@obsidion/l1-bridge"
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  TokenContract,
} from "@obsidion/sdk"

import { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import type { ObsidionWalletTest } from "@obsidion/sdk/test"
import { AccountManager } from "@aztec/aztec.js/wallet"

// -- Constants ---------------------------------------------------------------

const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

const DEPOSIT_AMOUNT = 100n * 10n ** 6n
const NONCE = 0n

// -- Helpers -----------------------------------------------------------------

async function isAnvilRunning(): Promise<boolean> {
  try {
    const client = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
    await client.getChainId()
    return true
  } catch {
    return false
  }
}

async function isAztecRunning(): Promise<boolean> {
  try {
    const node = createAztecNodeClient(AZTEC_NODE_URL)
    await node.getNodeInfo()
    return true
  } catch {
    return false
  }
}

// -- Test suite --------------------------------------------------------------

describe("E2E: CREATE2 stealth public claim flow", () => {
  let infraAvailable = false

  // L1 clients
  let publicClient: any
  let relayerWallet: any
  let funderWallet: any

  // Aztec infra
  let aztecNode: AztecNode
  let obsidionWallet: ObsidionWalletBackend
  let adminAccount: BaseAccount
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  let contractService: ContractService

  // L1 addresses
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`
  let factoryAddress: `0x${string}`

  // L2 addresses / contracts
  let l2TokenAddress: AztecAddress
  let l2BridgeAddress: AztecAddress
  let l2Token: TokenContract

  // Services
  let bridgeService: BridgeService

  // Alice stealth identity
  const aliceSecret = Fr.random()
  let aliceStealthKeys: ReturnType<typeof deriveStealthKeys>
  let aliceL2Address: AztecAddress

  // Computed deposit params
  let depositAddress: `0x${string}`
  let recipientHash: `0x${string}`
  let refundAddress: `0x${string}`
  let salt: `0x${string}`
  let sharedSecret: `0x${string}`
  let stealthTag: `0x${string}`

  beforeAll(async () => {
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning || !aztecRunning) {
      console.log("\n  Infrastructure not available.")
      console.log("   Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING CREATE2 STEALTH PUBLIC CLAIM FLOW TEST")
    console.log("=".repeat(60))

    // -- L1 clients -----------------------------------------------------------
    publicClient = createPublicClient({ chain: foundry, transport: http(L1_RPC_URL) })
    relayerWallet = createWalletClient({
      account: privateKeyToAccount(RELAYER_PRIVATE_KEY),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    funderWallet = createWalletClient({
      account: privateKeyToAccount(FUNDER_PRIVATE_KEY),
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // -- Aztec wallet ---------------------------------------------------------
    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
    console.log(`   Aztec registry: ${registryAddress}`)

    obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
      dataDirectory: `pxe-create2-public-test-${Date.now()}`,
    })

    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await obsidionWallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
    sponsoredFeePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address)

    const accountsData = await getInitialTestAccountsData()
    const deployerData = accountsData[0]
    const { account } = await obsidionWallet.createAdminAccount(
      deployerData.secret,
      deployerData.salt,
      undefined,
      sponsoredFeePaymentMethod,
    )
    adminAccount = account as BaseAccount
    console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

    // -- ContractService ------------------------------------------------------
    const storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
    contractService = ContractService.getInstance(
      storage,
      aztecNode,
      obsidionWallet.pxe,
      "sandbox",
      {
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
      },
    )

    // -- Deploy L1 contracts --------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L1 CONTRACTS")
    console.log("=".repeat(60))

    const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress)
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken
    factoryAddress = l1Deployment.stealthDepositFactory!
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)
    console.log(`   StealthDepositFactory: ${factoryAddress}`)

    // -- Deploy L2 Bridge (token=ZERO initially) ------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 BRIDGE")
    console.log("=".repeat(60))

    const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`
    const bridgeServiceConfig: BridgeServiceConfig = {
      l1Config: {
        l1RpcUrl: L1_RPC_URL,
        chainId: L1_CHAIN_ID,
        portalAddress,
        tokenAddress: l1TokenAddress,
        l2BridgeAddress: l2BridgePlaceholder,
      },
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1ChainId: L1_CHAIN_ID,
      l2TimeoutSeconds: 300,
      network: "sandbox",
      factoryAddress,
    }

    bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount)

    const l2Bridge = await bridgeService.deployL2Bridge(
      { tokenAddress: AztecAddress.ZERO, portalAddress },
      { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )
    l2BridgeAddress = l2Bridge.address
    console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

    // -- Deploy L2 Token ------------------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 TOKEN")
    console.log("=".repeat(60))

    const tokenDeploy = await deployTestToken(
      obsidionWallet as unknown as ObsidionWalletTest,
      adminAccount.getAddress(),
      l2BridgeAddress,
      adminAccount.getAddress(),
      0n,
      undefined,
      "BridgeTestToken",
      "BTT",
      6n,
      {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    )
    l2TokenAddress = tokenDeploy.contract.address
    l2Token = tokenDeploy.contract
    console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

    // -- Set token on bridge + initialize L1 portal ---------------------------
    console.log("\n" + "=".repeat(60))
    console.log("SETTING TOKEN ON BRIDGE & INITIALIZING L1 PORTAL")
    console.log("=".repeat(60))

    await bridgeService.setToken(l2TokenAddress, {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })

    await initializePortal(
      relayerWallet,
      publicClient,
      portalAddress,
      registryAddress,
      l1TokenAddress,
      l2BridgeAddress.toString() as `0x${string}`,
    )

    // -- Alice's stealth identity ---------------------------------------------
    console.log("\n" + "=".repeat(60))
    console.log("SETTING UP ALICE'S STEALTH IDENTITY")
    console.log("=".repeat(60))

    aliceStealthKeys = deriveStealthKeys(aliceSecret.toBigInt())
    const aliceRefundBase = deriveRefundBaseKeys(aliceSecret.toBigInt())
    const viewingKeyNode = extractViewingKeyNode(aliceStealthKeys.viewingPrivateKey)

    // Derive Alice's L2 Aztec address
    const aliceSalt = Fr.random()

    // Register Alice as a recipient on the PXE so balance queries work
    const sk = deriveMasterIncomingViewingSecretKey(aliceSecret)
    const accountContract = new SingleKeyAccountContract(GrumpkinScalar.fromBuffer(sk.toBuffer()))
    const accountManager = await AccountManager.create(
      obsidionWallet,
      aliceSecret,
      accountContract,
      aliceSalt,
    )

    const userAccount = await accountManager.getAccount()
    aliceL2Address = userAccount.getAddress()

    // add to the pxe
    await obsidionWallet.registerContract(
      accountManager.getInstance(),
      await accountContract.getContractArtifact(),
      userAccount.getSecretKey(),
    )

    console.log(`   Alice spending pub: ${aliceStealthKeys.spendingPublicKey}`)
    console.log(`   Alice L2 address: ${aliceL2Address.toString()}`)

    // -- Compute deposit address directly (no ENS resolver) -------------------
    console.log("\n" + "=".repeat(60))
    console.log("COMPUTING DEPOSIT ADDRESS")
    console.log("=".repeat(60))

    const stealthDeposit = generateStealthDeposit(
      aliceStealthKeys.spendingPublicKey,
      aliceL2Address.toString() as `0x${string}`,
      NONCE,
      portalAddress,
      L1_CHAIN_ID,
      viewingKeyNode,
    )

    recipientHash = stealthDeposit.recipientHash
    sharedSecret = stealthDeposit.sharedSecret.toString() as `0x${string}`
    stealthTag = stealthDeposit.stealthTag

    refundAddress = generateDeterministicRefundAddress(aliceRefundBase.refundBasePublicKey, NONCE)

    salt = computeSalt(recipientHash, refundAddress, l1TokenAddress)

    const bytecode = loadStealthDepositBytecode()
    depositAddress = computeDepositAddress(
      factoryAddress,
      salt,
      recipientHash,
      refundAddress,
      l1TokenAddress,
      portalAddress,
      bytecode,
    )

    console.log(`   Deposit address: ${depositAddress}`)
    console.log(`   Recipient hash: ${recipientHash}`)
    console.log(`   Refund address: ${refundAddress}`)

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 300_000)

  // -- Test: Fund → sweep → claim public → verify ----------------------------

  it("should fund, sweep, claim to public, and verify public balance", async () => {
    if (!infraAvailable) return

    console.log("\n Fund → sweep → claim to public → verify")

    // Step a: Mint tokens to funder, transfer to deposit address
    const funderAddress = funderWallet.account.address
    await mintTestTokens(funderWallet, publicClient, l1TokenAddress, funderAddress, DEPOSIT_AMOUNT)

    const transferHash = await funderWallet.writeContract({
      address: l1TokenAddress,
      abi: [
        {
          name: "transfer",
          type: "function",
          inputs: [
            { name: "to", type: "address" },
            { name: "amount", type: "uint256" },
          ],
          outputs: [{ name: "", type: "bool" }],
          stateMutability: "nonpayable",
        },
      ] as const,
      functionName: "transfer",
      args: [depositAddress, DEPOSIT_AMOUNT],
    })
    await publicClient.waitForTransactionReceipt({ hash: transferHash })
    console.log(`   Transferred ${DEPOSIT_AMOUNT / 10n ** 6n} tokens to deposit address`)

    // Step b: Register bridge contracts on PXE
    await bridgeService.registerBridgeContracts()

    // Step c: Sweep via SweepManager directly
    const sweepManager = bridgeService.getSweepManager()
    const sweepResult = await sweepManager.submitSweep(salt, recipientHash, refundAddress)
    console.log(
      `   Sweep result: amount=${sweepResult.amount}, leafIndex=${sweepResult.messageLeafIndex}`,
    )

    expect(sweepResult.amount).toBe(DEPOSIT_AMOUNT)

    // Step d: Claim on L2 (public balance)
    const claimReceipt = await bridgeService.claimOnL2({
      recipient: aliceL2Address,
      amount: sweepResult.amount,
      sharedSecret,
      stealthTag,
      nonce: NONCE,
      messageLeafIndex: sweepResult.messageLeafIndex,
      recipientHash: sweepResult.recipientHash,
    })
    console.log(`   L2 public claim tx: ${claimReceipt.txHash}`)

    // Step e: Verify Alice's L2 balance_of_public = DEPOSIT_AMOUNT
    const aliceBalance = await l2Token.methods
      .balance_of_public(aliceL2Address)
      .simulate({ from: aliceL2Address })
    expect(aliceBalance).toBe(DEPOSIT_AMOUNT)
    console.log(`   Alice L2 public balance: ${aliceBalance}`)

    // Step f: Verify the L1 deposit address has 0 balance
    const l1Balance = await sweepManager.getDepositBalance(depositAddress)
    expect(l1Balance).toBe(0n)
    console.log(`   L1 deposit address balance: 0 (verified)`)
  }, 300_000)
})
