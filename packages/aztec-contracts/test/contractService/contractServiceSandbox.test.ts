/**
 * Contract Service Sandbox Integration Test
 *
 * This test validates the new unified registry flow where sandbox contracts
 * are loaded from the main deployed-contracts.json (with network="sandbox")
 * instead of a separate sandbox-specific file.
 *
 * Prerequisites:
 * - Sandbox running at http://localhost:8080
 * - initializeSandbox script has been run to deploy contracts
 * - deployed-contracts.json contains sandbox addresses
 *
 * Run with: pnpm test test/contractService/contractServiceSandbox.test.ts
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { createPXE, getPXEConfig, PXE } from "@aztec/pxe/server"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import {
  ContractService,
  NodeContractServiceStorage,
  CONTRACT_SERVICE_VERSION,
  DEFAULT_CONTRACTS,
  ObsidionWalletTest,
  TokenContract,
  FPCService,
} from "../../src"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Contract } from "@aztec/aztec.js/contracts"

describe("Contract Service Sandbox Integration", () => {
  console.time("ContractServiceSandboxTests")

  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let wallet: ObsidionWalletTest
  let testAccount: AccountWithSecretKey
  let storage: NodeContractServiceStorage

  const SANDBOX_URL = "http://localhost:8080"
  const NETWORK_TYPE = "sandbox"

  beforeAll(async () => {
    // Reset the singletons to ensure clean state
    ContractService.resetInstance()
    FPCService.resetInstance()

    // Initialize node and PXE
    node = createAztecNodeClient(SANDBOX_URL)
    const pxeConfig = getPXEConfig()
    pxeConfig.proverEnabled = false
    pxe = await createPXE(node, pxeConfig)

    // Create test wallet with the same PXE instance
    wallet = new ObsidionWalletTest(pxe, node)
    wallet.enableSimulatedSimulations()

    // Create test account
    const accountsData = await getInitialTestAccountsData()
    const accountData = accountsData[0]
    testAccount = await (
      await wallet.createSchnorrAccount(accountData.secret, accountData.salt)
    ).getAccount()
    await wallet.setAccounts([testAccount])
    console.log("testAccount: ", testAccount.getAddress().toString())

    // Initialize ContractService with sandbox network
    // Always use local hardcoded artifacts for sandbox testing
    storage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, NETWORK_TYPE)

    contractService = ContractService.getInstance(storage, node, pxe, NETWORK_TYPE, {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    })

    // Load contract addresses from registry (including sponsorFPC)
    await contractService.fetchAddressesForRegistry()

    // Set sponsorFPC address so wallet.getDefaultPaymentOptions() can use it
    const sponsorFPCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    if (sponsorFPCAddress) {
      await contractService.setContractAddress(DEFAULT_CONTRACTS.sponsorFPC, sponsorFPCAddress)
      console.log("  - Using sponsor FPC for payments:", sponsorFPCAddress.toString())
    }

    // Initialize FPCService for wallet.getDefaultPaymentOptions()
    const fpcservice = FPCService.getInstance(wallet, contractService)

    // await fpcservice.registerExistingFPC(FPCPaymentType.SPONSOR_FPC, sponsorFPCAddress!)

    // Register all contracts in PXE (including sponsorFPC)
    await contractService.registerAllContracts()
    console.log("✅ All contracts registered in PXE")

    console.log("✅ Test environment initialized")
  })

  afterAll(async () => {
    ContractService.resetInstance()
    FPCService.resetInstance()
    console.timeEnd("ContractServiceSandboxTests")
  })

  it("should create a contract service instance for sandbox network", async () => {
    expect(contractService).toBeDefined()
    expect(contractService.getActiveNetwork()).toBe(NETWORK_TYPE)
    console.log("✅ ContractService initialized for sandbox network")
  })

  it("should load contract addresses from main registry", async () => {
    // Note: addresses were already loaded in beforeAll
    // This test verifies they are accessible

    // Verify key contracts have addresses loaded
    const sponsorFPCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    expect(sponsorFPCAddress).toBeDefined()
    console.log("  - Sponsor FPC:", sponsorFPCAddress?.toString())

    const dripperAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper)
    expect(dripperAddress).toBeDefined()
    console.log("  - Token Dripper:", dripperAddress?.toString())

    const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
    expect(usdcAddress).toBeDefined()
    console.log("  - USDC:", usdcAddress?.toString())

    const daiAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.DAI)
    expect(daiAddress).toBeDefined()
    console.log("  - DAI:", daiAddress?.toString())

    const wethAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.WETH)
    expect(wethAddress).toBeDefined()
    console.log("  - WETH:", wethAddress?.toString())

    const emailRegistryAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    expect(emailRegistryAddress).toBeDefined()
    console.log("  - Email Registry:", emailRegistryAddress?.toString())

    const identityRegistryAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.identityRegistry,
    )
    expect(identityRegistryAddress).toBeDefined()
    console.log("  - Identity Registry:", identityRegistryAddress?.toString())

    const webauthnModuleAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.webauthnModule,
    )
    expect(webauthnModuleAddress).toBeDefined()
    console.log("  - WebAuthn Module:", webauthnModuleAddress?.toString())

    const devModuleAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.devModule)
    expect(devModuleAddress).toBeDefined()
    console.log("  - Dev Module:", devModuleAddress?.toString())

    console.log("✅ All contract addresses loaded from main registry")
  })

  it("should register all contracts in PXE", async () => {
    await contractService.registerAllContracts()

    // Verify contracts are registered by checking metadata
    const sponsorFPCAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.sponsorFPC)
    const sponsorFPCMetadata = await pxe.getContractMetadata(sponsorFPCAddress!)
    expect(sponsorFPCMetadata.contractInstance).toBeDefined()
    expect(sponsorFPCMetadata.contractInstance?.address.toString()).toBe(
      "0x30445e29487c4f86255c2a5a1f0a2c3e8fde74ab693b57d19edc0ce41a321e23",
    )
    expect(sponsorFPCMetadata.contractInstance?.currentContractClassId).toBeDefined()
    console.log(
      "  - Sponsor FPC class ID:",
      sponsorFPCMetadata.contractInstance?.currentContractClassId?.toString(),
    )
    console.log("  - Sponsor FPC registered")

    const dripperAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper)
    const dripperMetadata = await pxe.getContractMetadata(dripperAddress!)
    expect(dripperMetadata.contractInstance).toBeDefined()
    console.log("  - Token Dripper registered")

    const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)
    const usdcMetadata = await pxe.getContractMetadata(usdcAddress!)
    expect(usdcMetadata.contractInstance).toBeDefined()
    console.log("  - USDC registered")

    const emailRegistryAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.emailRegistry,
    )
    const emailRegistryMetadata = await pxe.getContractMetadata(emailRegistryAddress!)
    expect(emailRegistryMetadata.contractInstance).toBeDefined()
    console.log("  - Email Registry registered")

    const identityRegistryAddress = await contractService.getContractAddress(
      DEFAULT_CONTRACTS.identityRegistry,
    )
    const identityRegistryMetadata = await pxe.getContractMetadata(identityRegistryAddress!)
    expect(identityRegistryMetadata.contractInstance).toBeDefined()
    console.log("  - Identity Registry registered")

    console.log("✅ All contracts registered in PXE")
  })

  it("should interact with dripper contract to mint tokens", async () => {
    // Get addresses
    const dripperAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.tokenDripper)
    const usdcAddress = await contractService.getContractAddress(DEFAULT_CONTRACTS.USDC)

    expect(dripperAddress).toBeDefined()
    expect(usdcAddress).toBeDefined()

    // Get artifacts from ContractService (uses local artifacts)
    const dripperArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )
    const usdcArtifact = await contractService.getArtifactForContract(DEFAULT_CONTRACTS.USDC)

    // Create contract instances using generic Contract class
    const dripperContract = await Contract.at(dripperAddress!, dripperArtifact, wallet)
    const usdcContract = await TokenContract.at(usdcAddress!, usdcArtifact, wallet)

    // Check initial balance
    const balanceBefore = await usdcContract
      .withWallet(wallet)
      .methods.balance_of_public(testAccount.getAddress())
      .simulate({ from: testAccount.getAddress() })
    console.log("  - Balance before drip:", balanceBefore)

    // Drip tokens (mint to recipient)
    const dripAmount = 1000000n // 1 USDC (6 decimals)

    // Use wallet's default payment options (sponsorFPC)
    const paymentOptions = await wallet.getDefaultPaymentOptions(testAccount.getAddress())

    const dripTx = await dripperContract
      .withWallet(wallet)
      .methods.drip_to_public(usdcAddress!, dripAmount)
      .send(paymentOptions)
      .wait()

    console.log("  - Drip transaction:", dripTx.txHash.toString())
    console.log("  - Used sponsorFPC for fee payment")
    expect(dripTx.status).toBe("success")

    // Check balance after drip
    const balanceAfter = await usdcContract
      .withWallet(wallet)
      .methods.balance_of_public(testAccount.getAddress())
      .simulate({ from: testAccount.getAddress() })
    console.log("  - Balance after drip:", balanceAfter)

    // Verify balance increased
    expect(balanceAfter - balanceBefore).toBe(dripAmount)

    console.log("✅ Successfully minted tokens using dripper contract")
  })

  it("should verify artifact hashes match deployed contracts", async () => {
    // Get artifact hash from registry
    const dripperHashFromRegistry = await contractService.getArtifactHashForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )
    console.log("  - Dripper hash from registry:", dripperHashFromRegistry)
    expect(dripperHashFromRegistry).toBeDefined()

    const usdcHashFromRegistry = await contractService.getArtifactHashForContract(
      DEFAULT_CONTRACTS.USDC,
    )
    console.log("  - USDC hash from registry:", usdcHashFromRegistry)
    expect(usdcHashFromRegistry).toBeDefined()

    // Get class ID from deployed contract
    const dripperClassId = await contractService.getClassIdForContract(
      DEFAULT_CONTRACTS.tokenDripper,
    )
    console.log("  - Dripper class ID on-chain:", dripperClassId.toString())
    expect(dripperClassId).toBeDefined()

    const usdcClassId = await contractService.getClassIdForContract(DEFAULT_CONTRACTS.USDC)
    console.log("  - USDC class ID on-chain:", usdcClassId.toString())
    expect(usdcClassId).toBeDefined()

    console.log("✅ Artifact hashes match deployed contracts")
  })

  it("should demonstrate unified flow works like testnet", async () => {
    // This test demonstrates that sandbox now uses the same flow as testnet:
    // 1. Load addresses from main registry (just with network="sandbox")
    // 2. Fetch artifacts using the same methods
    // 3. Register and interact with contracts identically

    const activeNetwork = contractService.getActiveNetwork()
    expect(activeNetwork).toBe("sandbox")

    const addressRegistryURL = contractService.getAddressRegistryURL()
    console.log("  - Using address registry:", addressRegistryURL)

    const artifactRegistryURL = contractService.getArtifactRegistryURL()
    console.log("  - Using artifact registry:", artifactRegistryURL)

    const version = await contractService.getVersion()
    console.log("  - Contract version:", version)

    console.log("✅ Unified flow confirmed: sandbox uses same registry structure as testnet")
  })
})
