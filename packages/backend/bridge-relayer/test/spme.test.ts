// Goal of this test is to use the bridge, get it to create the paylink contract, and then claim it with another transaction from l2?.

////////////////////////  Changes that needed to be made to the paylink contract ////////////////////////

// Disclaimer: this is single PXE currently

// For the flow from l1 - l2, the changes we made is having the paylink constructor call in the token-bridge contract,
// this allows for the user to make one transaction for it all to work

// For the paylink contract, we have the exit to L1 function in the claim function. This allows for a one transaction claim.
// The issue with this is that we need an authwit for this from the paylink contract, as the flow is
// Entrypoint -> Escrow -> Bridge -> Token (Burn)
// For this we needed to add  verify_private_authwit function to verify the authwit so we could create it and add it to the transaction for
// bridge to ask the token to burn the tokens.
// IDK if this is safe at all, if anyone with the keys can now generate authwits for the paylink contract.
// We also made the withdraw class for the relayer to send to the user!

/**
 * Bridge Relayer E2E Integration Test
 *
 * Tests the complete L1→L2 bridging flow:
 * 1. Deploy L1 contracts (BridgePolicy, ObsidionTokenPortal, TestERC20)
 * 2. Deploy L2 contracts (Token, ObsidionTokenBridge via BridgeService)
 * 3. Setup deposit EOA (EIP-7702 + init)
 * 4. Deposit tokens to EOA
 * 5. Sweep tokens to portal
 * 6. Wait for L1→L2 message
 * 7. Claim tokens on L2
 * 8. Verify L2 balance
 *
 * Prerequisites:
 * - Aztec sandbox running with Prague EVM: `aztec start --local-network`
 *   (This starts both Anvil with EIP-7702 support and Aztec sandbox)
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest"
// Use @aztec/viem to avoid type conflicts
import { createPublicClient, createWalletClient, http } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress, EthAddress } from "@aztec/aztec.js/addresses"
import { computeSecretHash } from "@aztec/aztec.js/crypto"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AccountWithSecretKey, BaseAccount } from "@aztec/aztec.js/account"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { deployTestToken } from "../../../aztec-contracts/test/utils/helper.js"

import { deployBridgeContracts, initializePortal, mintTestTokens } from "@obsidion/l1-bridge"
// Use Aztec standard Token for testing (supports set_minter)
// NOTE: ObsidionTokenBridge now uses mutable config, so it can work with
// any token contract. The bridge is deployed first with token=ZERO,
// then token is deployed with bridge as minter, then setToken() is called.
import {
  getSponsoredFPCInstance,
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  PaylinkService,
  EmailRegistryService,
  TokenService,
  DEFAULT_CONTRACTS,
  PublicKeyRegistry,
  prepareJwtFromProvider,
  encodeJwtInput,
  computeNonce,
  TokenContract,
} from "@obsidion/sdk"
import {
  Contract,
  getContractInstanceFromInstantiationParams,
  type ContractInstanceWithAddress,
} from "@aztec/aztec.js/contracts"
import { ObsidionWalletBackend } from "../../src/ObsidionWalletBackend.js"
import { BridgeService, type BridgeServiceConfig } from "../src/BridgeService.js"
import { deriveKeys } from "@aztec/aztec.js/keys"
import type { FieldLike } from "@aztec/aztec.js/abi"
import {
  createJwtPayload,
  setupJwtMocking,
  generateMultipleJwts,
} from "../../../aztec-contracts/test/utils/email.js"
import type { KeyPair } from "../../../aztec-contracts/test/utils/jwt.js"
import type { ObsidionWalletTest } from "../../../aztec-contracts/src/obsidion/ObsidionWalletTest.js"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { deriveMasterIncomingViewingSecretKey } from "@aztec/stdlib/keys"

// Anvil default accounts (pre-funded with 10000 ETH each)
const RELAYER_PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const
const FUNDER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const

// Test configuration
const L1_RPC_URL = "http://localhost:8545"
const AZTEC_NODE_URL = "http://localhost:8080"
const L1_CHAIN_ID = 31337n

// Deposit amount (100 tokens with 18 decimals)
const DEPOSIT_AMOUNT = 100n * 10n ** 18n

/**
 * Helper to check if anvil is running
 */
async function isAnvilRunning(): Promise<boolean> {
  try {
    const client = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })
    await client.getChainId()
    return true
  } catch {
    return false
  }
}

/**
 * Helper to check if Aztec node is running
 */
async function isAztecRunning(): Promise<boolean> {
  try {
    const node = createAztecNodeClient(AZTEC_NODE_URL)
    await node.getNodeInfo()
    return true
  } catch {
    return false
  }
}

const balanceOfAbi = [
  {
    name: "balanceOf",
    type: "function",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
  },
] as const

describe("E2E: Bridge Relayer Full Flow", () => {
  // Skip entire suite if infra isn't running
  let infraAvailable = false

  // L1 Clients - use `any` to avoid viem type conflicts between versions
  let publicClient: any
  let relayerWallet: any
  let funderWallet: any

  // Aztec infrastructure
  let aztecNode: AztecNode
  let obsidionWallet: ObsidionWalletBackend
  let adminAccount: BaseAccount

  // L1 Contract addresses
  let policyAddress: `0x${string}`
  let portalAddress: `0x${string}`
  let l1TokenAddress: `0x${string}`
  let registryAddress: `0x${string}`

  // L2 Contract addresses
  let l2TokenAddress: AztecAddress
  let l2BridgeAddress: AztecAddress
  let emailRegistryAddress: AztecAddress
  let paylinkAddress: AztecAddress
  let paylinkInstance: ContractInstanceWithAddress
  let paylinkSecret: Fr

  // L2 Contracts
  let l2Token: TokenContract

  // Bridge Service
  let bridgeService: BridgeService
  let emailRegistryService: EmailRegistryService
  let paylinkService: PaylinkService
  let tokenService: TokenService
  let contractService: ContractService

  // Fee payment
  let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

  // JWT mocking - set up once in beforeAll so mock keys get registered in the email registry
  let restoreJwtFetch: (() => void) | undefined
  let jwtKeyPairs: KeyPair[]

  let args: {
    amount: bigint
    hash: FieldLike
    token: AztecAddress
    from_claimable: bigint
    until_claimable: bigint
    registry_address: AztecAddress
    sender_hash: FieldLike
  }

  // Test user
  const USER_SECRET_KEY = Fr.random()
  const DERIVATION_INDEX = 0
  let userRecipientAddress: AztecAddress

  afterAll(async () => {
    if (restoreJwtFetch) {
      restoreJwtFetch()
    }
  })

  beforeAll(async () => {
    // Check infrastructure
    const [anvilRunning, aztecRunning] = await Promise.all([isAnvilRunning(), isAztecRunning()])

    if (!anvilRunning || !aztecRunning) {
      console.log("\n⚠️  Infrastructure not available.")
      console.log("   Start with: aztec start --local-network\n")
      return
    }

    infraAvailable = true

    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZING INFRASTRUCTURE")
    console.log("=".repeat(60))

    // Setup L1 clients
    publicClient = createPublicClient({
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const relayerAccount = privateKeyToAccount(RELAYER_PRIVATE_KEY)
    relayerWallet = createWalletClient({
      account: relayerAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    const funderAccount = privateKeyToAccount(FUNDER_PRIVATE_KEY)
    funderWallet = createWalletClient({
      account: funderAccount,
      chain: foundry,
      transport: http(L1_RPC_URL),
    })

    // Setup Aztec wallet
    aztecNode = createAztecNodeClient(AZTEC_NODE_URL)
    const nodeInfo = await aztecNode.getNodeInfo()
    registryAddress = nodeInfo.l1ContractAddresses.registryAddress.toString() as `0x${string}`
    console.log(`   Aztec registry: ${registryAddress}`)

    // Create ObsidionWalletBackend
    obsidionWallet = await ObsidionWalletBackend.create(aztecNode, {
      dataDirectory: `pxe-bridge-test-${Date.now()}`,
    })

    // Setup sponsored FPC first (needed for account deployment)
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await obsidionWallet.pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
    sponsoredFeePaymentMethod = new SponsoredFeePaymentMethod(sponsoredFPCInstance.address)
    console.log(`   Sponsored FPC: ${sponsoredFPCInstance.address.toString()}`)

    // Get admin account using createAdminAccount
    const accountsData = await getInitialTestAccountsData()
    const deployerData = accountsData[0]
    const { account } = await obsidionWallet.createAdminAccount(
      deployerData.secret,
      deployerData.salt,
      undefined, // use default signing key derivation
      sponsoredFeePaymentMethod,
    )
    adminAccount = account
    console.log(`   Admin account: ${adminAccount.getAddress().toString()}`)

    // Create user recipient address (use admin for simplicity in test)
    userRecipientAddress = adminAccount.getAddress()

    // Initialize ContractService (required for BridgeService which extends ServiceContractBase)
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

    // ========================================
    // STEP 1: Deploy L1 contracts first (portal without initialization)
    // ========================================
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L1 CONTRACTS (without initialization)")
    console.log("=".repeat(60))

    const l1Deployment = await deployBridgeContracts(relayerWallet, publicClient, registryAddress)
    policyAddress = l1Deployment.bridgePolicy
    portalAddress = l1Deployment.tokenPortal
    l1TokenAddress = l1Deployment.testToken

    console.log(`   BridgePolicy: ${policyAddress}`)
    console.log(`   TokenPortal: ${portalAddress}`)
    console.log(`   TestERC20: ${l1TokenAddress}`)

    // ========================================
    // STEP 2: Setup BridgeService and Deploy L2 Bridge (with token=ZERO)
    // ========================================
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 BRIDGE (with token=ZERO initially)")
    console.log("=".repeat(60))

    // Placeholder L2 bridge address for initial BridgeService config
    const l2BridgePlaceholder = ("0x" + "00".repeat(32)) as `0x${string}`

    const bridgeServiceConfig: BridgeServiceConfig = {
      l1Config: {
        l1RpcUrl: L1_RPC_URL,
        chainId: L1_CHAIN_ID,
        policyAddress,
        portalAddress,
        tokenAddress: l1TokenAddress,
        l2BridgeAddress: l2BridgePlaceholder,
      },
      relayerPrivateKey: RELAYER_PRIVATE_KEY,
      l1Chain: foundry,
      l1ChainId: L1_CHAIN_ID,
      l2TimeoutSeconds: 300,
      isSandbox: true,
    }

    bridgeService = new BridgeService(bridgeServiceConfig, obsidionWallet, adminAccount)

    // Deploy L2 Bridge with token=ZERO (will be set later via setToken)
    console.log("   Deploying L2 Bridge via BridgeService (token=ZERO)...")
    const l2Bridge = await bridgeService.deployL2Bridge(
      {
        tokenAddress: AztecAddress.ZERO, // Will be set later via setToken()
        portalAddress,
      },
      { from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } },
    )
    l2BridgeAddress = l2Bridge.address
    console.log(`   L2 Bridge: ${l2BridgeAddress.toString()}`)

    // ========================================
    // STEP 3: Deploy L2 Token (with bridge as minter)
    // ========================================
    console.log("\n" + "=".repeat(60))
    console.log("DEPLOYING L2 TOKEN CONTRACT (with bridge as minter)")
    console.log("=".repeat(60))

    // Deploy token using Aztec standard Token (supports set_minter)
    // Now that we have the bridge address, we can set it as minter

    const tokenDeploy = await deployTestToken(
      obsidionWallet as unknown as ObsidionWalletTest,
      adminAccount.getAddress(),
      l2BridgeAddress,
      adminAccount.getAddress(),
      0n,
      undefined,
      "BridgeTestToken",
      "BTT",
      18n,
      {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    )

    l2TokenAddress = tokenDeploy.contract.address
    l2Token = tokenDeploy.contract
    console.log(`   L2 Token: ${l2TokenAddress.toString()}`)

    // guess we gotta hope hes the minter

    // Set bridge as minter
    // console.log("   Setting bridge as minter on token...")
    // await l2Token.methods
    //   .set_minter(l2BridgeAddress, true)
    //   .send({ from: adminAccount.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } })

    // // Verify bridge is a minter
    // const isMinter = await l2Token.methods
    //   .is_minter(l2BridgeAddress)
    //   .simulate({ from: adminAccount.getAddress() })
    // console.log(`   Bridge is minter: ${isMinter === 1n}`)
    // console.log("   ✅ Bridge is now a minter")

    // ========================================
    // STEP 4: Set token on bridge (updates bridge config + initializes L2Claimer)
    // ========================================
    console.log("\n" + "=".repeat(60))
    console.log("SETTING TOKEN ON BRIDGE & INITIALIZING L1 PORTAL")
    console.log("=".repeat(60))

    // Set token on bridge (this also initializes L2Claimer with token info)
    console.log("   Setting token on bridge...")
    await bridgeService.setToken(l2TokenAddress, {
      from: adminAccount.getAddress(),
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    console.log("   ✅ Token set on bridge")

    // ========================================
    // STEP 5: Initialize L1 portal with L2 bridge address
    // ========================================
    console.log("   Initializing L1 TokenPortal with L2 bridge address...")
    await initializePortal(
      relayerWallet,
      publicClient,
      portalAddress,
      registryAddress,
      l1TokenAddress,
      l2BridgeAddress.toString() as `0x${string}`,
    )

    // Update BridgeManager config with actual L2 bridge address
    bridgeService.getBridgeManager().setL2BridgeAddress(l2BridgeAddress.toString() as `0x${string}`)

    // create the email registry service
    const GOOGLE_CLIENT_ID = "obsidion-wallet.apps.googleusercontent.com"
    const APPLE_AUD = "signin.obsidion.xyz"
    const BACKEND_URL = "http://localhost:5010/email"
    const networkID = poseidon2Hash([BigInt(await aztecNode.getBlockNumber())])
    emailRegistryService = new EmailRegistryService(
      obsidionWallet,
      adminAccount,
      BACKEND_URL,
      [GOOGLE_CLIENT_ID, APPLE_AUD],
      networkID.toString(),
    )

    // Set up JWT mocking BEFORE deploying the email registry so the mock JWK keys
    // are what get fetched and registered in the contract during deployEmailRegistryAndInitialize.
    const dummyPayload = createJwtPayload("test@obsidion.xyz", "0")
    const mockSetup = setupJwtMocking(dummyPayload)
    jwtKeyPairs = mockSetup.keyPairs
    restoreJwtFetch = mockSetup.restoreFetch

    // deploy the email registry service
    const emailRegistry = await emailRegistryService.deployEmailRegistryAndInitialize({
      sendOptions: {
        from: adminAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod },
      },
    })
    emailRegistryAddress = emailRegistry.address

    // create the token service
    tokenService = await TokenService.create(obsidionWallet, adminAccount)

    console.log("   ✅ Bridge service initialized")
    console.log("\n" + "=".repeat(60))
    console.log("INITIALIZATION COMPLETE")
    console.log("=".repeat(60) + "\n")
  }, 300_000) // 5 minute timeout for setup

  it("should compute correct constant secret hash", async () => {
    // This test computes the correct CONSTANT_SECRET_HASH using Aztec's Poseidon2
    // The result should be used in ObsidionTokenPortal.sol
    const secretHash = await computeSecretHash(Fr.ZERO)
    console.log(`\n*** Correct CONSTANT_SECRET_HASH (Poseidon2): ${secretHash.toString()} ***\n`)

    // Store for use in other tests
    expect(secretHash.toString()).toMatch(/^0x[a-fA-F0-9]+$/)
  })

  it("should derive deterministic deposit address", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    const address1 = bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    const address2 = bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)

    expect(address1).toBe(address2)
    expect(address1).toMatch(/^0x[a-fA-F0-9]{40}$/)
    console.log(`Deposit address: ${address1}`)
  })

  it("should determine the paylink address ", async () => {
    paylinkService = new PaylinkService(
      obsidionWallet,
      adminAccount,
      tokenService,
      contractService,
      emailRegistryAddress,
    )

    //create the commitment
    const commitment = await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.sendToEmail, {
      email: "test@obsidion.xyz",
    })

    const senderPrehash = BigInt(funderWallet.account.address)

    args = {
      amount: DEPOSIT_AMOUNT,
      hash: commitment,
      token: l2TokenAddress,
      from_claimable: BigInt(Math.floor(Date.now() / 1000) + 600), // 10 min in future so grace-period refund window stays open
      until_claimable: BigInt(Math.floor(Date.now() / 1000) + 86400),
      registry_address: emailRegistryAddress,
      sender_hash: poseidon2Hash([senderPrehash]),
    }

    // manually compute the address as this will be a new artifact
    paylinkSecret = Fr.random()
    const artifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.l1SendToEmail)
    paylinkInstance = await getContractInstanceFromInstantiationParams(artifact, {
      constructorArgs: [
        args.amount,
        args.hash,
        args.token,
        args.registry_address,
        args.from_claimable,
        args.until_claimable,
        args.sender_hash,
      ],
      salt: new Fr(0n),
      publicKeys: (await deriveKeys(paylinkSecret)).publicKeys,
      deployer: l2BridgeAddress,
    })
    // not sure if the deployer is correct, its being deployed in the contract,
    // but is this going to derive it correctly?

    //register the contract
    await obsidionWallet.registerContract(paylinkInstance, artifact, paylinkSecret)

    console.log(`   Paylink address: ${paylinkInstance.address}`)
    paylinkAddress = paylinkInstance.address
  })

  it("should complete full L1→L2 bridge flow", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    console.log("\n" + "=".repeat(60))
    console.log("STARTING E2E TEST: Full L1→L2 Bridge Flow")
    console.log("=".repeat(60))

    // ========================================
    // STEP 1: Setup deposit EOA
    // ========================================
    console.log("\n📋 STEP 1: Setup deposit EOA")

    const depositEOA = bridgeService.getDepositAddress(USER_SECRET_KEY, DERIVATION_INDEX)
    console.log(`   Deposit EOA: ${depositEOA}`)

    // Create and submit setup
    const signatures = await bridgeService.createSetupSignatures(
      USER_SECRET_KEY,
      paylinkAddress,
      DERIVATION_INDEX,
    )
    console.log(`   RecipientHash: ${signatures.recipientHash}`)

    // Only recipientHash goes on-chain (privacy-preserving)
    const setupResult = await bridgeService.setupDepositEOA(signatures)
    console.log(`   Setup TX: ${setupResult.txHash}`)

    // Verify EOA is initialized
    const isInitialized = await bridgeService.isEOAInitialized(depositEOA)
    expect(isInitialized).toBe(true)
    console.log("   ✅ EOA initialized with delegation and recipient hash")

    // ========================================
    // STEP 2: Deposit tokens to EOA
    // ========================================
    console.log("\n📋 STEP 2: Deposit tokens to EOA")

    // Mint tokens to funder
    const funderAddress = funderWallet.account!.address
    await mintTestTokens(funderWallet, publicClient, l1TokenAddress, funderAddress, DEPOSIT_AMOUNT)
    console.log(`   Minted ${DEPOSIT_AMOUNT / 10n ** 18n} tokens to funder`)

    // Transfer to deposit EOA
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
      args: [depositEOA, DEPOSIT_AMOUNT],
    })
    await publicClient.waitForTransactionReceipt({ hash: transferHash })

    const balance = await bridgeService.getDepositBalance(depositEOA)
    expect(balance).toBe(DEPOSIT_AMOUNT)
    console.log(`   ✅ Deposit EOA balance: ${balance / 10n ** 18n} tokens`)

    // ========================================
    // STEP 3: Check initial L2 balance
    // ========================================
    console.log("\n📋 STEP 3: Check initial L2 balance")

    const initialL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    console.log(`   Initial L2 private balance: ${initialL2Balance}`)

    // ========================================
    // STEP 4: Execute full bridge flow (sweep + claim)
    // ========================================
    console.log("\n📋 STEP 4: Execute full bridge flow (sweep + claim)")

    // Process the deposit - this sweeps L1 and claims on L2 (private balance)
    const bridgeResult = await bridgeService.processDeposit(
      depositEOA,
      paylinkAddress,
      BigInt(DERIVATION_INDEX),
      true, // claim to private balance
      args.hash,
      args.from_claimable,
      args.until_claimable,
      args.registry_address,
      args.sender_hash,
      sponsoredFeePaymentMethod,
    )

    console.log(`   L1 Sweep TX: ${bridgeResult.sweep.txHash}`)
    console.log(`   L2 Claim TX: ${bridgeResult.claimReceipt.txHash.toString()}`)
    console.log(`   Amount bridged: ${bridgeResult.amount / 10n ** 18n} tokens`)

    // ========================================
    // STEP 5: Verify L2 balance
    // ========================================
    console.log("\n📋 STEP 5: Verify L2 balance")

    const finalL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })

    const expectedBalance = initialL2Balance + DEPOSIT_AMOUNT
    expect(finalL2Balance).toBe(expectedBalance)
    console.log(`   Final L2 private balance: ${finalL2Balance / 10n ** 18n} tokens`)
    console.log("   ✅ L2 private balance increased by bridged amount")

    // Verify L1 EOA is empty
    const finalL1Balance = await bridgeService.getDepositBalance(depositEOA)
    expect(finalL1Balance).toBe(0n)
    console.log("   ✅ L1 deposit EOA is empty")

    console.log("\n" + "=".repeat(60))
    console.log("E2E TEST COMPLETE: Full L1→L2 Bridge Flow SUCCESS")
    console.log("=".repeat(60) + "\n")
  }, 300_000) // 5 minute timeout

  it("should refund the paylink back to l1 ! ", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // get the l1 funder address balance
    const funderBalanceBefore = await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })
    console.log(`   Funder balance: ${funderBalanceBefore / 10n ** 18n} tokens`)

    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // ── 3. Create authwit: L1SendToEmail authorizes bridge to burn_private ────
    // L1SendToEmail.verify_private_authwit signs with ivpk_m derived from paylinkSecret.
    // The bridge calls token.burn_private(paylinkAddress, amount, 0), which triggers
    // verify_private_authwit on L1SendToEmail. We must provide a Schnorr signature
    // over the outer_hash (authwit message hash) so the contract can verify it.
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, obsidionWallet)
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, DEPOSIT_AMOUNT, 0)
    const chainInfo = await obsidionWallet.getChainInfo()
    const messageHash = await computeAuthWitMessageHash(
      { caller: l2BridgeAddress, action: burnCall },
      chainInfo,
    )
    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    // ── 4. Call claim() ───────────────────────────────────────────────────────
    const l1RecipientEthAddress = EthAddress.fromString(funderWallet.account.address)

    const interaction = paylinkContract.methods.refund_grace_period(
      l2TokenAddress,
      l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(portalAddress),
    )

    // Simulate first to get a detailed error if something fails
    const sim = await interaction.simulate({
      from: adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    const tx = await interaction.send({
      from: adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    console.log("tx", tx)

    expect(tx.status).toBe("checkpointed")
    console.log(`   Refund TX: ${tx.txHash.toString()}`)

    const finalL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(finalL2Balance).toBe(0n)

    const finalL1Balance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })
    console.log(`   Final L1 funder balance: ${finalL1Balance / 10n ** 18n} tokens`)
    expect(finalL1Balance).toBe(funderBalanceBefore + DEPOSIT_AMOUNT)
    console.log("   ✅ L1 funder balance increased by bridged amount")
  })

  it.skip("should claim the paylink back to l1 ! ", async () => {
    if (!infraAvailable) {
      console.log("Skipping: infrastructure not available")
      return
    }

    // ── 1. JWT setup ──────────────────────────────────────────────────────────
    // Nonce is bound to the address of the claim caller (adminAccount = msg_sender in claim())
    const noncePreimage = Fr.random().toBigInt()
    const nonce = computeNonce(noncePreimage, adminAccount.getAddress().toBigInt())

    // Use the same keyPairs registered in the email registry during beforeAll.
    // generateMultipleJwts signs with the same key whose kid is already in the contract.
    const jwtPayload = createJwtPayload("test@obsidion.xyz", nonce)
    const [jwt] = generateMultipleJwts([jwtPayload], jwtKeyPairs)

    // Encode JWT into the struct the contract expects
    const publicKeyRegistry = new PublicKeyRegistry()
    const { input } = await prepareJwtFromProvider(jwt, noncePreimage, publicKeyRegistry, "google")
    const encodedJwt = encodeJwtInput(input)

    // ── 2. Reconstruct the L1SendToEmail contract instance ────────────────────
    const l1SendToEmailArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.l1SendToEmail,
    )
    const paylinkContract = Contract.at(paylinkAddress, l1SendToEmailArtifact, obsidionWallet)

    console.log("paylinkContract", paylinkContract.address)

    // ── 3. Create authwit: L1SendToEmail authorizes bridge to burn_private ────
    // L1SendToEmail.verify_private_authwit signs with ivpk_m derived from paylinkSecret.
    // The bridge calls token.burn_private(paylinkAddress, amount, 0), which triggers
    // verify_private_authwit on L1SendToEmail. We must provide a Schnorr signature
    // over the outer_hash (authwit message hash) so the contract can verify it.
    const tokenArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)
    const tokenContract = Contract.at(l2TokenAddress, tokenArtifact, obsidionWallet)
    const burnCall = tokenContract.methods.burn_private(paylinkAddress, DEPOSIT_AMOUNT, 0)
    const chainInfo = await obsidionWallet.getChainInfo()
    const messageHash = await computeAuthWitMessageHash(
      { caller: l2BridgeAddress, action: burnCall },
      chainInfo,
    )
    const signingKey = GrumpkinScalar.fromBuffer(
      deriveMasterIncomingViewingSecretKey(paylinkSecret).toBuffer(),
    )
    const schnorr = new Schnorr()
    const signature = await schnorr.constructSignature(messageHash.toBuffer(), signingKey)
    const authwit = new AuthWitness(messageHash, [...signature.toBuffer()])

    // ── 4. Call claim() ───────────────────────────────────────────────────────
    const l1RecipientEthAddress = EthAddress.fromString(funderWallet.account.address)

    const interaction = paylinkContract.methods.claim(
      encodedJwt,
      l2TokenAddress,
      emailRegistryAddress,
      l2BridgeAddress,
      new Fr(L1_CHAIN_ID),
      l1RecipientEthAddress,
      EthAddress.fromString(portalAddress),
    )

    const sim = await interaction.simulate({
      from: adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })
    console.log("sim", sim)

    // const profile = await interaction.profile({
    //   from: adminAccount.getAddress(),
    //   fee: { paymentMethod: sponsoredFeePaymentMethod },
    //   authWitnesses: [authwit],
    //   profileMode: "gates",
    //   skipProofGeneration: true,
    // })
    // console.log("profile", profile)

    const tx = await interaction.send({
      from: adminAccount.getAddress(),
      authWitnesses: [authwit],
      fee: { paymentMethod: sponsoredFeePaymentMethod },
    })

    expect(tx.status).toBe("checkpointed")
    console.log(`   Claim TX: ${tx.txHash.toString()}`)

    // ── 5. Verify L2 balance of paylink contract is 0 ─────────────────────────
    const finalL2Balance = await l2Token.methods
      .balance_of_private(paylinkAddress)
      .simulate({ from: paylinkAddress })
    expect(finalL2Balance).toBe(0n)
    console.log("   L2 paylink balance is now 0")

    // ── 6. Finalize: withdraw from L1 portal ──────────────────────────────────
    // The claim() tx created an L2→L1 message. Now the relayer submits the
    // outbox proof to ObsidionTokenPortal.withdraw() to release ERC20 to recipient.
    console.log("\n📋 STEP 6: Finalize L2→L1 withdrawal")

    const blockNumber = tx.blockNumber!

    const initialL1Balance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })
    console.log(`   Initial L1 recipient balance: ${initialL1Balance / 10n ** 18n} tokens`)

    const l1TxHash = await bridgeService.withdrawFromL1({
      blockNumber,
      amount: DEPOSIT_AMOUNT,
      recipient: funderWallet.account.address,
    })
    console.log(`   L1 Withdrawal TX: ${l1TxHash}`)

    const finalL1Balance = await publicClient.readContract({
      address: l1TokenAddress,
      abi: balanceOfAbi,
      functionName: "balanceOf",
      args: [funderWallet.account.address],
    })
    expect(finalL1Balance).toBe(initialL1Balance + DEPOSIT_AMOUNT)
    console.log(`   ✅ L1 recipient received ${DEPOSIT_AMOUNT / 10n ** 18n} tokens`)
  })
})
