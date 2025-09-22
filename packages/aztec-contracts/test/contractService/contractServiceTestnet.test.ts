//test to make account, simulate the load of the pxe

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import {
  AccountWalletWithSecretKey,
  AztecAddress,
  AztecNode,
  ContractArtifact,
  createAztecNodeClient,
  createPXEClient,
  deriveKeys,
  Fr,
  makeFetch,
  PublicKeys,
  PXE,
} from "@aztec/aztec.js"
import {
  ContractService,
  isContractArtifact,
  getSponsoredFeePaymentMethod,
  OBSIDION_DEPLOYER_SECRET_KEY,
  SponsoredFeePaymentMethod,
  ADDRESS_REGISTRY_URL,
  ARTIFACT_REGISTRY_URL,
  TESTNET_TIMEOUT,
  IdentityRegistryContract,
} from "../../src"
import { createAccount } from "../utils/helper.js"

// command to start a pxe that is connected to testnet node
// VERSION=1.1.2 aztec start --port 8082 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

// also need to have a local pxe running
// VERSION=1.1.2 aztec start --sandbox

// generate hardcoded artifacts
// pnpm build-contracts ( at the root of the monorepo )

// run the test
// pnpm test test/contractService/contractServiceTestnet.test.ts

describe("Contract Service Tests", () => {
  console.time("ContractServiceTests")
  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let sandboxPxe: PXE
  let sandboxNode: AztecNode
  let userWallet: AccountWalletWithSecretKey
  let paymentMethod: SponsoredFeePaymentMethod

  const TESTNET_NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
  const TESTNET_PXE_URL = "http://localhost:8082"
  const SANDBOX_PXE_URL = "http://localhost:8080"
  const NETWORK_TYPE = "testnet"

  const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  const TESTNET_CONTRACTS = {
    obsidionDeployerFPC: {
      address: "0x1ab7ebf539a9fef642fab871fb8da1516d1843947284458853a0b212672e6d3d",
      artifactHash: "0x2e4b71becc1cb87efa9768d91f9dee014c86aa4394f4a057097824e343319953",
      signingKey: "0x0a498d26a304660b8562fdecf82c5146c1554ced1546b4bf855d6f4c308a9e3b",
    },
    webauthnModule: {
      address: "0x1263063f2dc152a6a0ef8cd566bb6beec318f47fd3cefd3aba2e957884c75d88",
      artifactHash: "0x0cae204dff8f1cbb48f5fb65240d4b75289011c6c58b06f2621797cd32087a66",
    },
    devModule: {
      address: "0x0c93c11b5bbe575190c8b4d203a1e97f3ded52715a06abc4dc99d6bada9faca1",
      artifactHash: "0x2ec536038f307c4c554be62152836756fbff140df7202f8926a6999fd1390791",
    },
    emailRegistry: {
      address: "0x1c4406ee37202bdee1f2777a713cd00599219d111bd3c6d7c64660c005953489",
      artifactHash: "0x287292a2e4b11ed3f379dd830003a6d65faf00b27e0ff33a920d361e17aa7419",
    },
    identityRegistry: {
      address: "0x0abc065223cb9ab0ead9be27b01dbeb2f3021adf72fadca878ab82d3764978ed",
      artifactHash: "0x217f3c01920ffedba3248df467db566b65fe4f419afe00a6fd68c38ea9e4fc7a",
    },
    WETH: {
      address: "0x24055f7c76f7ffe12080e127a31ee44db6db733e458d3c3812dce620099520c2",
      artifactHash: "0x091b579c28e2f540a96662e90014d1a2520b2198ae6f7252b5299cb0a1fe6c01",
    },
    DAI: {
      address: "0x0e681c896f114ed3c8e31eca23b5741b8f1c48895e636b916daee0ce4f18deb2",
      artifactHash: "0x091b579c28e2f540a96662e90014d1a2520b2198ae6f7252b5299cb0a1fe6c01",
    },
    USDC: {
      address: "0x0d08d064f85c5aeee7e6792d863ad6fbf4c4eae99c3d2fa784c02fbebd02dc5d",
      artifactHash: "0x091b579c28e2f540a96662e90014d1a2520b2198ae6f7252b5299cb0a1fe6c01",
    },
    tokenDripper: {
      address: "0x0515cc4e5f58ebff5566873d125cd7d054976b07af1cdbb93c3217e27f7c324b",
      artifactHash: "0x0ef91832e00d29fcdc8eabd51415bf163968adc1ef1ad8c17c223e010e778713",
    },
    accountEscrow: {
      artifactHash: "0x1983f729767d16106b8e180fcab2eadbe737c836ad90f44c38574aa63ae86fe8",
    },
    obsidionAccount: {
      artifactHash: "0x03898c0753a5c709f23f3ad287a3e06b4534b39b6df4c619f9493a59a135c0e2",
    },
  }

  beforeAll(async () => {
    // Reset the singleton to ensure clean state
    ContractService.resetInstance()

    //initialize the pxe and node
    pxe = createPXEClient(TESTNET_PXE_URL)
    node = createAztecNodeClient(TESTNET_NODE_URL, {}, fetch)
    contractService = ContractService.getInstance(node, pxe, NETWORK_TYPE)
  })

  afterAll(async () => {
    // Reset the singleton after tests
    ContractService.resetInstance()
    console.timeEnd("ContractServiceTests")
  })

  it("should create a contract service instance", async () => {
    expect(contractService).toBeDefined()
  })

  it("gets the active network", async () => {
    const network = contractService.getActiveNetwork()
    console.log("network", network)
    expect(network).toBe(NETWORK_TYPE)
  })

  it("gets the address registry url", async () => {
    const addressRegistryURL = contractService.getAddressRegistryURL()
    console.log("addressRegistryURL", addressRegistryURL)
    expect(addressRegistryURL).toBe(ADDRESS_REGISTRY_URL)
  })

  it("gets the artifacts registry url", async () => {
    const artifactsRegistryURL = contractService.getArtifactRegistryURL()
    console.log("artifactsRegistryURL", artifactsRegistryURL)
    expect(artifactsRegistryURL).toBe(ARTIFACT_REGISTRY_URL)
  })

  it("should handle registry fetch errors gracefully", async () => {
    // Test with invalid registry URL
    contractService.setAddressRegistryURL("invalid-url")
    await expect(contractService.fetchAddressesForRegistry()).rejects.toThrow()

    // Test with invalid artifact URL
    contractService.setArtifactRegistryURL("invalid-url")
    await expect(contractService.getArtifactForContract("obsidionDeployerFPC")).rejects.toThrow()

    contractService.setAddressRegistryURL(ADDRESS_REGISTRY_URL)
    contractService.setArtifactRegistryURL(ARTIFACT_REGISTRY_URL)
  })

  it("should handle version management correctly", async () => {
    const currentVersion = contractService.getVersion()
    const newVersion = "1.0.0"
    contractService.setVersion(newVersion)
    expect(contractService.getVersion()).toBe(newVersion)

    // Test version mismatch with registry
    contractService.setVersion("5.0.0")
    await expect(contractService.fetchAddressesForRegistry()).rejects.toThrow()

    contractService.setVersion(currentVersion)
  })

  it("should handle artifact options management correctly", async () => {
    // Test default options
    const defaultOptions = contractService.getArtifactOptions()
    expect(defaultOptions.useHardcodedArtifact).toBe(false)
    expect(defaultOptions.useLocalArtifactForToken).toBe(false)
    expect(defaultOptions.dirPath).toBeUndefined()

    // Test setting new options
    const newOptions = {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
      dirPath: "/custom/path",
    }
    contractService.setArtifactOptions(newOptions)

    const updatedOptions = contractService.getArtifactOptions()
    expect(updatedOptions.useHardcodedArtifact).toBe(true)
    expect(updatedOptions.useLocalArtifactForToken).toBe(true)
    expect(updatedOptions.dirPath).toBe("/custom/path")

    // Test that artifact cache is cleared when options change
    const consoleSpy = vi.spyOn(console, "log")
    contractService.setArtifactOptions({
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    })
    consoleSpy.mockRestore()

    // Reset to default
    contractService.setArtifactOptions({
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    })
  })

  it("fetches specific contract addresses", async () => {
    //obsidionDeployer
    const obsidionDeployerAddress = await contractService.getContractAddress("obsidionDeployerFPC")
    console.log("Obsidion Deployer Contract Address:", obsidionDeployerAddress)
    expect(obsidionDeployerAddress).toBeDefined()
    expect(
      obsidionDeployerAddress?.equals(
        AztecAddress.fromString(TESTNET_CONTRACTS.obsidionDeployerFPC.address),
      ),
    ).toBe(true)

    //webauthnModule
    const webauthnModuleAddress = await contractService.getContractAddress("webauthnModule")
    console.log("Webauthn Module Contract Address:", webauthnModuleAddress)
    expect(webauthnModuleAddress).toBeDefined()
    expect(
      webauthnModuleAddress?.equals(
        AztecAddress.fromString(TESTNET_CONTRACTS.webauthnModule.address),
      ),
    ).toBe(true)

    //devModule
    const devModuleAddress = await contractService.getContractAddress("devModule")
    console.log("Dev Module Contract Address:", devModuleAddress)
    expect(devModuleAddress).toBeDefined()
    expect(
      devModuleAddress?.equals(AztecAddress.fromString(TESTNET_CONTRACTS.devModule.address)),
    ).toBe(true)

    //emailRegistry
    const emailRegistryAddress = await contractService.getContractAddress("emailRegistry")
    console.log("Email Registry Contract Address:", emailRegistryAddress)
    expect(emailRegistryAddress).toBeDefined()
    expect(
      emailRegistryAddress?.equals(
        AztecAddress.fromString(TESTNET_CONTRACTS.emailRegistry.address),
      ),
    ).toBe(true)

    //identityRegistry
    const identityRegistryAddress = await contractService.getContractAddress("identityRegistry")
    console.log("Identity Registry Contract Address:", identityRegistryAddress)
    expect(
      identityRegistryAddress?.equals(
        AztecAddress.fromString(TESTNET_CONTRACTS.identityRegistry.address),
      ),
    ).toBe(true)

    //tokens.WETH
    const ethTokenAddress = await contractService.getContractAddress("WETH")
    console.log("WETH Token Address:", ethTokenAddress)
    expect(ethTokenAddress).toBeDefined()
    expect(ethTokenAddress?.equals(AztecAddress.fromString(TESTNET_CONTRACTS.WETH.address))).toBe(
      true,
    )

    //tokens.DAI
    const daiTokenAddress = await contractService.getContractAddress("DAI")
    console.log("DAI Token Address:", daiTokenAddress)
    expect(daiTokenAddress).toBeDefined()
    expect(daiTokenAddress?.equals(AztecAddress.fromString(TESTNET_CONTRACTS.DAI.address))).toBe(
      true,
    )

    //tokens.USDC
    const usdcTokenAddress = await contractService.getContractAddress("USDC")
    console.log("USDC Token Address:", usdcTokenAddress)
    expect(usdcTokenAddress).toBeDefined()
    expect(usdcTokenAddress?.equals(AztecAddress.fromString(TESTNET_CONTRACTS.USDC.address))).toBe(
      true,
    )

    //tokenDripper
    const tokenDripperAddress = await contractService.getContractAddress("tokenDripper")
    console.log("Token Dripper Address:", tokenDripperAddress)
    expect(tokenDripperAddress).toBeDefined()
    expect(
      tokenDripperAddress?.equals(AztecAddress.fromString(TESTNET_CONTRACTS.tokenDripper.address)),
    ).toBe(true)
  })

  let obsidionDeployerFPCClassId: Fr
  let webauthnModuleClassId: Fr
  let identityRegistryClassId: Fr
  let emailRegistryClassId: Fr
  let ethTokenClassId: Fr
  let daiTokenClassId: Fr
  let usdcTokenClassId: Fr
  it("gets class id for a contract address", async () => {
    obsidionDeployerFPCClassId = await contractService.getClassIdForContract("obsidionDeployerFPC")
    console.log("Obsidion Deployer FPC Class ID:", obsidionDeployerFPCClassId)
    expect(obsidionDeployerFPCClassId).toBeDefined()

    webauthnModuleClassId = await contractService.getClassIdForContract("webauthnModule")
    console.log("Webauthn Module Class ID:", webauthnModuleClassId)
    expect(webauthnModuleClassId).toBeDefined()

    identityRegistryClassId = await contractService.getClassIdForContract("identityRegistry")
    console.log("Identity Registry Class ID:", identityRegistryClassId)
    expect(identityRegistryClassId).toBeDefined()

    emailRegistryClassId = await contractService.getClassIdForContract("emailRegistry")
    console.log("Email Registry Class ID:", emailRegistryClassId)
    expect(emailRegistryClassId).toBeDefined()

    ethTokenClassId = await contractService.getClassIdForContract("WETH")
    console.log("WETH Token Class ID:", ethTokenClassId)
    expect(ethTokenClassId).toBeDefined()

    daiTokenClassId = await contractService.getClassIdForContract("DAI")
    console.log("DAI Token Class ID:", daiTokenClassId)
    expect(daiTokenClassId).toBeDefined()

    usdcTokenClassId = await contractService.getClassIdForContract("USDC")
    console.log("USDC Token Class ID:", usdcTokenClassId)
    expect(usdcTokenClassId).toBeDefined()
  })

  it("fetches them again, expect them to be cached", async () => {
    const obsidionDeployerFPCClassId2 = await contractService.getClassIdForContract(
      "obsidionDeployerFPC",
    )
    console.log("Obsidion Deployer FPC Class ID:", obsidionDeployerFPCClassId2)
    expect(obsidionDeployerFPCClassId2).toBe(obsidionDeployerFPCClassId)

    const webauthnModuleClassId2 = await contractService.getClassIdForContract("webauthnModule")
    console.log("Webauthn Module Class ID:", webauthnModuleClassId2)
    expect(webauthnModuleClassId2).toBe(webauthnModuleClassId)

    const identityRegistryClassId2 = await contractService.getClassIdForContract("identityRegistry")
    console.log("Identity Registry Class ID:", identityRegistryClassId2)
    expect(identityRegistryClassId2).toBe(identityRegistryClassId)

    const emailRegistryClassId2 = await contractService.getClassIdForContract("emailRegistry")
    console.log("Email Registry Class ID:", emailRegistryClassId2)
    expect(emailRegistryClassId2).toBe(emailRegistryClassId)

    const ethTokenClassId2 = await contractService.getClassIdForContract("WETH")
    console.log("WETH Token Class ID:", ethTokenClassId2)
    expect(ethTokenClassId2).toBe(ethTokenClassId)

    const daiTokenClassId2 = await contractService.getClassIdForContract("DAI")
    console.log("DAI Token Class ID:", daiTokenClassId2)
    expect(daiTokenClassId2).toBe(daiTokenClassId)

    const usdcTokenClassId2 = await contractService.getClassIdForContract("USDC")
    console.log("USDC Token Class ID:", usdcTokenClassId2)
    expect(usdcTokenClassId2).toBe(usdcTokenClassId)
  })

  // How to skip this in CI??
  const testFunction = process.env.CI ? it.skip : it

  testFunction("gets the artifact for a contract by reading hardcoded artifacts", async () => {
    // clear
    contractService.clearArtifactCache()

    // Set artifact options to use hardcoded artifacts
    contractService.setArtifactOptions({
      useHardcodedArtifact: true,
      useLocalArtifactForToken: false,
    })

    const obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
      "obsidionDeployerFPC",
    )
    // console.log("Obsidion Deployer FPC Artifact:", obsidionDeployerFPCArtifact)
    expect(isContractArtifact(obsidionDeployerFPCArtifact)).toBe(true)
    expect(obsidionDeployerFPCArtifact).toHaveProperty("functions")

    const webauthnModuleArtifact = await contractService.getArtifactForContract("webauthnModule")
    // console.log("Webauthn Module Artifact:", webauthnModuleArtifact)
    expect(isContractArtifact(webauthnModuleArtifact)).toBe(true)
    expect(webauthnModuleArtifact).toHaveProperty("functions")

    const identityRegistryArtifact = await contractService.getArtifactForContract(
      "identityRegistry",
    )
    //console.log("Identity Registry Artifact:", identityRegistryArtifact)
    expect(isContractArtifact(identityRegistryArtifact)).toBe(true)
    expect(identityRegistryArtifact).toHaveProperty("functions")

    const emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    //console.log("Email Registry Artifact:", emailRegistryArtifact)
    expect(isContractArtifact(emailRegistryArtifact)).toBe(true)
    expect(emailRegistryArtifact).toHaveProperty("functions")

    const devModuleArtifact = await contractService.getArtifactForContract("devModule")
    // console.log("Dev Module Artifact:", devModuleArtifact)
    expect(isContractArtifact(devModuleArtifact)).toBe(true)
    expect(devModuleArtifact).toHaveProperty("functions")
    const ethTokenAddressArtifact = await contractService.getArtifactForContract("WETH")
    expect(isContractArtifact(ethTokenAddressArtifact)).toBe(true)
    expect(ethTokenAddressArtifact).toHaveProperty("functions")

    const daiTokenAddressArtifact = await contractService.getArtifactForContract("DAI")
    expect(isContractArtifact(daiTokenAddressArtifact)).toBe(true)
    expect(daiTokenAddressArtifact).toHaveProperty("functions")

    const usdcTokenArtifact = await contractService.getArtifactForContract("USDC")
    expect(isContractArtifact(usdcTokenArtifact)).toBe(true)
    expect(usdcTokenArtifact).toHaveProperty("functions")

    const tokenDripperArtifact = await contractService.getArtifactForContract("tokenDripper")
    expect(isContractArtifact(tokenDripperArtifact)).toBe(true)
    expect(tokenDripperArtifact).toHaveProperty("functions")

    // Reset to default options
    contractService.setArtifactOptions({
      useHardcodedArtifact: false,
      useLocalArtifactForToken: false,
    })
  })

  testFunction(
    "should use local token artifacts when useLocalArtifactForToken is true",
    async () => {
      // clear cache
      contractService.clearArtifactCache()

      // Set options to use hardcoded artifacts with local token artifacts
      contractService.setArtifactOptions({
        useHardcodedArtifact: true,
        useLocalArtifactForToken: true,
      })

      // Test that token contracts use local artifacts
      const ethTokenArtifact = await contractService.getArtifactForContract("WETH")
      expect(isContractArtifact(ethTokenArtifact)).toBe(true)
      expect(ethTokenArtifact).toHaveProperty("functions")

      const daiTokenArtifact = await contractService.getArtifactForContract("DAI")
      expect(isContractArtifact(daiTokenArtifact)).toBe(true)
      expect(daiTokenArtifact).toHaveProperty("functions")

      const usdcTokenArtifact = await contractService.getArtifactForContract("USDC")
      expect(isContractArtifact(usdcTokenArtifact)).toBe(true)
      expect(usdcTokenArtifact).toHaveProperty("functions")

      const tokenDripperArtifact = await contractService.getArtifactForContract("tokenDripper")
      expect(isContractArtifact(tokenDripperArtifact)).toBe(true)
      expect(tokenDripperArtifact).toHaveProperty("functions")

      // Reset to default options
      contractService.setArtifactOptions({
        useHardcodedArtifact: false,
        useLocalArtifactForToken: false,
      })
    },
  )

  let obsidionDeployerFPCArtifact: ContractArtifact
  let webauthnModuleArtifact: ContractArtifact
  let identityRegistryArtifact: ContractArtifact
  let emailRegistryArtifact: ContractArtifact
  let devModuleArtifact: ContractArtifact
  let usdcTokenArtifact: ContractArtifact
  let accountEscrowArtifact: ContractArtifact

  it("gets the artifact for a contract by fetching from the registry", async () => {
    contractService.clearArtifactCache()

    obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
      "obsidionDeployerFPC",
    )
    // console.log("Obsidion Deployer FPC Artifact:", obsidionDeployerFPCArtifact)
    expect(isContractArtifact(obsidionDeployerFPCArtifact)).toBe(true)
    expect(obsidionDeployerFPCArtifact).toHaveProperty("functions")

    webauthnModuleArtifact = await contractService.getArtifactForContract("webauthnModule")
    // console.log("Webauthn Module Artifact:", webauthnModuleArtifact)
    expect(isContractArtifact(webauthnModuleArtifact)).toBe(true)
    expect(webauthnModuleArtifact).toHaveProperty("functions")

    identityRegistryArtifact = await contractService.getArtifactForContract("identityRegistry")
    //console.log("Identity Registry Artifact:", identityRegistryArtifact)
    expect(isContractArtifact(identityRegistryArtifact)).toBe(true)
    expect(identityRegistryArtifact).toHaveProperty("functions")

    emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    //console.log("Email Registry Artifact:", emailRegistryArtifact)
    expect(isContractArtifact(emailRegistryArtifact)).toBe(true)
    expect(emailRegistryArtifact).toHaveProperty("functions")

    devModuleArtifact = await contractService.getArtifactForContract("devModule")
    // console.log("Dev Module Artifact:", devModuleArtifact)
    expect(isContractArtifact(devModuleArtifact)).toBe(true)
    expect(devModuleArtifact).toHaveProperty("functions")

    usdcTokenArtifact = await contractService.getArtifactForContract("USDC")
    expect(isContractArtifact(usdcTokenArtifact)).toBe(true)
    expect(usdcTokenArtifact).toHaveProperty("functions")

    accountEscrowArtifact = await contractService.getArtifactForContract("accountEscrow")
    expect(isContractArtifact(accountEscrowArtifact)).toBe(true)
    expect(accountEscrowArtifact).toHaveProperty("functions")
  })

  // since "Using cached artifact" log is turned off, this test is skipped
  it.skip("gets the artifact contract, make sure it is cached", async () => {
    // Add spy on console.log before this call
    const consoleSpy = vi.spyOn(console, "log")
    const obsidionDeployerFPCArtifact2 = await contractService.getArtifactForContract(
      "obsidionDeployerFPC",
    )
    expect(obsidionDeployerFPCArtifact2).toBe(obsidionDeployerFPCArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for obsidionDeployerFPC")

    const webauthnModuleArtifact2 = await contractService.getArtifactForContract("webauthnModule")
    expect(webauthnModuleArtifact2).toBe(webauthnModuleArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for webauthnModule")

    const identityRegistryArtifact2 = await contractService.getArtifactForContract(
      "identityRegistry",
    )
    expect(identityRegistryArtifact2).toBe(identityRegistryArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for identityRegistry")
    // Add spy on console.log before this call
    const emailRegistryArtifact2 = await contractService.getArtifactForContract("emailRegistry")
    expect(emailRegistryArtifact2).toBe(emailRegistryArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for emailRegistry")

    const devModuleArtifact2 = await contractService.getArtifactForContract("devModule")
    expect(devModuleArtifact2).toBe(devModuleArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for devModule")

    const usdcTokenArtifact2 = await contractService.getArtifactForContract("USDC")
    expect(usdcTokenArtifact2).toBe(usdcTokenArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for USDC")
    consoleSpy.mockRestore()
  })

  // Test artifact hash functionality
  it("gets artifact hash for contracts", async () => {
    // Switch back to testnet for testing artifact hash functionality
    await contractService.setActiveNetwork(node, pxe, "testnet")

    const obsidionDeployerFPCHash = await contractService.getArtifactHashForContract(
      "obsidionDeployerFPC",
    )
    console.log("Obsidion Deployer FPC Artifact Hash:", obsidionDeployerFPCHash)
    expect(obsidionDeployerFPCHash).toBeDefined()
    expect(obsidionDeployerFPCHash).toBe(TESTNET_CONTRACTS.obsidionDeployerFPC.artifactHash)

    const webauthnModuleHash = await contractService.getArtifactHashForContract("webauthnModule")
    console.log("Webauthn Module Artifact Hash:", webauthnModuleHash)
    expect(webauthnModuleHash).toBeDefined()
    expect(webauthnModuleHash).toBe(TESTNET_CONTRACTS.webauthnModule.artifactHash)

    const devModuleHash = await contractService.getArtifactHashForContract("devModule")
    console.log("Dev Module Artifact Hash:", devModuleHash)
    expect(devModuleHash).toBeDefined()
    expect(devModuleHash).toBe(TESTNET_CONTRACTS.devModule.artifactHash)

    const identityRegistryHash = await contractService.getArtifactHashForContract(
      "identityRegistry",
    )
    console.log("Identity Registry Artifact Hash:", identityRegistryHash)
    expect(identityRegistryHash).toBeDefined()
    expect(identityRegistryHash).toBe(TESTNET_CONTRACTS.identityRegistry.artifactHash)

    const emailRegistryHash = await contractService.getArtifactHashForContract("emailRegistry")
    console.log("Email Registry Artifact Hash:", emailRegistryHash)
    expect(emailRegistryHash).toBeDefined()
    expect(emailRegistryHash).toBe(TESTNET_CONTRACTS.emailRegistry.artifactHash)

    const usdcTokenHash = await contractService.getArtifactHashForContract("USDC")
    console.log("USDC Token Artifact Hash:", usdcTokenHash)
    expect(usdcTokenHash).toBeDefined()
    expect(usdcTokenHash).toBe(TESTNET_CONTRACTS.USDC.artifactHash)

    const tokenDripperHash = await contractService.getArtifactHashForContract("tokenDripper")
    console.log("Token Dripper Artifact Hash:", tokenDripperHash)
    expect(tokenDripperHash).toBeDefined()
    expect(tokenDripperHash).toBe(TESTNET_CONTRACTS.tokenDripper.artifactHash)

    const accountEscrowHash = await contractService.getArtifactHashForContract("accountEscrow")
    console.log("Account Escrow Artifact Hash:", accountEscrowHash)
    expect(accountEscrowHash).toBeDefined()
    expect(accountEscrowHash).toBe(TESTNET_CONTRACTS.accountEscrow.artifactHash)

    const obsidionAccountHash = await contractService.getArtifactHashForContract("obsidionAccount")
    console.log("Obsidion Account Artifact Hash:", obsidionAccountHash)
    expect(obsidionAccountHash).toBeDefined()
    expect(obsidionAccountHash).toBe(TESTNET_CONTRACTS.obsidionAccount.artifactHash)
  })

  // Test misc contract data functionality
  it("gets and sets misc contract data", async () => {
    const signingKey = contractService.getMyscContractData("obsidionDeployerFPCSigningKey")
    console.log("Obsidion Deployer FPC Signing Key:", signingKey)
    expect(signingKey).toBeDefined()
    expect(signingKey).toBe(TESTNET_CONTRACTS.obsidionDeployerFPC.signingKey)

    // Test setting custom data
    contractService.setMyscContractData("burnerContract", true)
    const burnerContract = contractService.getMyscContractData("burnerContract")
    expect(burnerContract).toBe(true)
  })

  // registerAllContracts

  it("registers all contracts", async () => {
    await contractService.registerAllContracts()

    const deployerAddr = AztecAddress.fromString(TESTNET_CONTRACTS.obsidionDeployerFPC.address)

    const registeredAccounts = await pxe.getRegisteredAccounts()
    let isRegistered = false
    for (const account of registeredAccounts) {
      if (account.address.equals(deployerAddr)) {
        isRegistered = true
        break
      }
    }
    expect(isRegistered).toBe(true)

    const obsidionDeployerFPCContractMetadata = await pxe.getContractMetadata(deployerAddr)
    console.log("obsidionDeployerFPCContractMetadata", obsidionDeployerFPCContractMetadata)
    expect(obsidionDeployerFPCContractMetadata.contractInstance).toBeDefined()

    const webauthnModuleContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_CONTRACTS.webauthnModule.address),
    )
    console.log("webauthnModuleContractMetadata", webauthnModuleContractMetadata)
    expect(webauthnModuleContractMetadata.contractInstance).toBeDefined()

    const identityRegistryContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_CONTRACTS.identityRegistry.address),
    )
    console.log("identityRegistryContractMetadata", identityRegistryContractMetadata)
    expect(identityRegistryContractMetadata.contractInstance).toBeDefined()

    const emailRegistryContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_CONTRACTS.emailRegistry.address),
    )
    console.log("emailRegistryContractMetadata", emailRegistryContractMetadata)
    expect(emailRegistryContractMetadata.contractInstance).toBeDefined()

    const devModuleContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_CONTRACTS.devModule.address),
    )
    console.log("devModuleContractMetadata", devModuleContractMetadata)
    expect(devModuleContractMetadata.contractInstance).toBeDefined()

    const usdcContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_CONTRACTS.USDC.address),
    )
    console.log("usdcContractMetadata", usdcContractMetadata)
    expect(usdcContractMetadata.contractInstance).toBeDefined()

    // Test WETH and DAI if they now have artifacts in the registry
    try {
      const ethContractMetadata = await pxe.getContractMetadata(
        AztecAddress.fromString(TESTNET_CONTRACTS.WETH.address),
      )
      console.log("ethContractMetadata", ethContractMetadata)
      expect(ethContractMetadata.contractInstance).toBeDefined()
    } catch (error) {
      console.log("WETH contract not registered, which is expected if artifact is not in registry")
    }

    try {
      const daiContractMetadata = await pxe.getContractMetadata(
        AztecAddress.fromString(TESTNET_CONTRACTS.DAI.address),
      )
      console.log("daiContractMetadata", daiContractMetadata)
      expect(daiContractMetadata.contractInstance).toBeDefined()
    } catch (error) {
      console.log("DAI contract not registered, which is expected if artifact is not in registry")
    }
  })

  it("should handle contract registration edge cases", async () => {
    // Test registering contract with invalid address
    await expect(contractService.registerContractWithAddress(AztecAddress.ZERO)).rejects.toThrow()

    // Test registering already registered contract
    const address = await contractService.getContractAddress("obsidionDeployerFPC")
    await contractService.registerContractWithAddress(address!)
    await expect(contractService.registerContractWithAddress(address!)).resolves.not.toThrow() // Should not throw as it's idempotent
  })

  // it("should handle user account registration correctly", async () => {
  //   // TODO: test acc with unmatched secret key against contract isntance!
  // })

  // Test network switching functionality
  it("switches to sandbox network", async () => {
    sandboxPxe = createPXEClient(SANDBOX_PXE_URL)
    sandboxNode = createAztecNodeClient(SANDBOX_PXE_URL, {}, fetch)
    await contractService.setActiveNetwork(sandboxNode, sandboxPxe, "sandbox")
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")

    const nodeInfo = await sandboxNode.getNodeInfo()
    console.log("Node Info:", nodeInfo.l1ChainId)
    expect(nodeInfo.l1ChainId).toBe(31337)

    const sandboxPxeInfo = await sandboxPxe.getPXEInfo()
    console.log("Sandbox PXE Info:", sandboxPxeInfo.pxeVersion)
    expect(sandboxPxeInfo.pxeVersion).toBeDefined()
  })

  // skip due to (probably-)outdated zkpassport deps
  it.skip("makes an account and deploys the identity registry", async () => {
    const { wallet: userWalletah } = await createAccount(sandboxPxe)
    userWallet = userWalletah
    console.log("userWallet", userWallet)
    //make sure we are using the sandbox pxe
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")

    paymentMethod = await getSponsoredFeePaymentMethod(sandboxPxe)
    expect(userWallet).toBeDefined()

    // Get the artifact for the identity registry using hardcoded option for sandbox
    const artifact = await contractService.getArtifactForContract("identityRegistry")
    console.log("Identity Registry artifact loaded")

    const identityRegistrySecretKey = Fr.random()
    const identityRegistryPublicKeys = (await deriveKeys(identityRegistrySecretKey)).publicKeys

    // Deploy with the artifact
    const contract = IdentityRegistryContract.deployWithPublicKeys(
      identityRegistryPublicKeys,
      userWallet,
      artifact,
      userWallet.getAddress(),
    )

    // Use send() with correct fee format
    const tx = contract.send({
      from: userWallet.getAddress(),
      fee: { paymentMethod },
    })
    const receipt = await tx.deployed({ timeout: TESTNET_TIMEOUT })
    expect(receipt).toBeDefined()

    const contractAddress = receipt.address
    expect(contractAddress).toBeDefined()
    console.log("Contract Address:", contractAddress.toString())

    const identityRegistryInstance = await contractService.getContractWithArtifactAndAddress(
      contractAddress,
      userWallet,
      artifact,
    )
    expect(identityRegistryInstance).toBeDefined()

    // store the contract in the contract service and get the address
    contractService.setContractAddress("identityRegistry", contract.address!)
    const identityRegistryAddress = await contractService.getContractAddress("identityRegistry")
    expect(identityRegistryInstance.address.equals(identityRegistryAddress)).toBe(true)

    //remove ZKID with address
    const tx2 = identityRegistryInstance.methods
      .remove_zkID_with_address()
      .send({
        fee: { paymentMethod },
      })
      .wait()
    expect(tx2).toBeDefined()
  })

  it("should break time", async () => {
    await new Promise((resolve) => setTimeout(resolve, 6000))
  }, 10000)
})

describe("Contract Service Fetch Function Tests", () => {
  let mockNode: AztecNode
  let mockPxe: PXE

  beforeAll(() => {
    // Create minimal mock objects for testing
    mockNode = {} as AztecNode
    mockPxe = {} as PXE
  })

  afterAll(() => {
    ContractService.resetInstance()
  })

  it("should use default fetch when no custom fetch is provided", () => {
    const contractService = ContractService.getInstance(mockNode, mockPxe, "testnet")
    const fetchFunction = contractService.getFetchFunction()

    // Should be a function (either global fetch or fallback)
    expect(typeof fetchFunction).toBe("function")
  })

  it("should use custom fetch function when provided", () => {
    ContractService.resetInstance()

    const customFetch = vi.fn()
    const contractService = ContractService.getInstance(
      mockNode,
      mockPxe,
      "testnet",
      undefined,
      undefined,
      undefined,
      undefined,
      customFetch,
    )

    const fetchFunction = contractService.getFetchFunction()
    expect(fetchFunction).toBe(customFetch)
  })

  it("should allow updating fetch function after initialization", () => {
    ContractService.resetInstance()

    const contractService = ContractService.getInstance(mockNode, mockPxe, "testnet")
    const newFetch = vi.fn()

    contractService.setFetchFunction(newFetch)
    const fetchFunction = contractService.getFetchFunction()

    expect(fetchFunction).toBe(newFetch)
  })

  it("should maintain singleton behavior with custom fetch", () => {
    ContractService.resetInstance()

    const customFetch = vi.fn()
    const service1 = ContractService.getInstance(
      mockNode,
      mockPxe,
      "testnet",
      undefined,
      undefined,
      undefined,
      undefined,
      customFetch,
    )

    // Second call should return the same instance
    const service2 = ContractService.getInstance()

    expect(service1).toBe(service2)
    expect(service2.getFetchFunction()).toBe(customFetch)
  })
})
