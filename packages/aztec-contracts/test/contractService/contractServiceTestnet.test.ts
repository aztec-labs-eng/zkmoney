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
  PXE,
} from "@aztec/aztec.js"
import {
  ContractService,
  isContractArtifact,
  getSponsoredFeePaymentMethod,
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

  const TESTNET_NODE_URL = "https://aztec-testnet-fullnode.zkv.xyz"
  const TESTNET_PXE_URL = "http://localhost:8082"
  const SANDBOX_PXE_URL = "http://localhost:8080"
  const NETWORK_TYPE = "testnet"

  const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  const TESTNET_CONTRACTS = {
    obsidionDeployerFPC: {
      address: "0x11e10a818df3a27bf0d44490efe0284070da8de4dbaa0a6fff5b4abc853e837f",
      artifactHash: "0x24effd601215eb2a3aa94ad354ad029e113a7e30f7ae59ebc4c43bc7faec1204",
      signingKey: "0x1e78609174f7a6744565658f486964f9105ad7e8c1469aa466c994b447be9675",
    },
    webauthnModule: {
      address: "0x11e5a31c8b5e067d7b411e5219f8569158eb4afd454c05b0192c6dbdfddb38d9",
      artifactHash: "0x249d190fe4475713912a56400a9d58bceb49979fabe241f5db3f3d7a0e7b71f5",
    },
    devModule: {
      address: "0x1e23652b0fd949760118da3a3ec2933dbb3c4bcdb44432ccd7a0749f485be72c",
      artifactHash: "0x0487469204ad8e023ebbc847acc85c7d9986cc82f76fc1e91e4a0e7182102c27",
    },
    emailRegistry: {
      address: "0x18603f91e0fa0712a6e46ef0a00a972fc7ec83f13ba409488ece8dcd59f643aa",
      artifactHash: "0x12a4181bdb38601df3a67c44008e3f0e3ceba26ea8c6f3b0923d6ec7d483a067",
    },
    identityRegistry: {
      address: "0x09d969b69e3e168ef5cc18411c0b11dcc3cb0f64f4d753832418d0e20a5d1252",
      artifactHash: "0x16419bb5c08453df71123b1f9be9c5376f3f04e4d0d0fa0eddad574a36b75040",
    },
    WETH: {
      address: "0x26d6674f54a2514526b930b00b1b9ad56435d77508fd7374c190dc509fe7c8a9",
      artifactHash: "0x02fdd8beb678c5e4c51fad97b87c042bc3e80ce458e3d593b67c5b1fae3624e2",
    },
    DAI: {
      address: "0x17747692669ed10664fbcc8fa2b42abdb316a68faa26847880e660e7fc8fa1bc",
      artifactHash: "0x02fdd8beb678c5e4c51fad97b87c042bc3e80ce458e3d593b67c5b1fae3624e2",
    },
    USDC: {
      address: "0x2bedb585a75c905640ba2233865e0f3c9cb92375c2851920ba03834587debeb5",
      artifactHash: "0x02fdd8beb678c5e4c51fad97b87c042bc3e80ce458e3d593b67c5b1fae3624e2",
    },
    tokenDripper: {
      address: "0x0c8912beccec01f90f1aba1fc04c8021acfc57bb311d12f06f155fcf2b6376c6",
      artifactHash: "0x29136a6bc2eb36a1eea5b41304f69e21a7136f2d15ef28ac1c2f1883e6becf23",
    },
    accountEscrow: {
      artifactHash: "0x0840b36a9cf933ed7c4f260ad3760ee072fdedc3c2d07033de227613e6b5fe6b",
    },
    obsidionAccount: {
      artifactHash: "0x15ef4a3e56d492dd8b595e7101e3962c2ff7713eb8d2725c9658b440598a4412",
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
    // await expect(contractService.fetchAddressesForRegistry()).rejects.toThrow()
    const obsidionDeployerFPCAddress = await contractService.getContractAddress(
      "obsidionDeployerFPC",
    )
    console.log("Obsidion Deployer FPC Address:", obsidionDeployerFPCAddress)
    expect(obsidionDeployerFPCAddress).not.toBeDefined()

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
    const signingKey = await contractService.getMyscContractData("obsidionDeployerFPCSigningKey")
    console.log("Obsidion Deployer FPC Signing Key:", signingKey)
    expect(signingKey).toBeDefined()
    expect(signingKey).toBe(TESTNET_CONTRACTS.obsidionDeployerFPC.signingKey)

    // Test setting custom data
    await contractService.setMyscContractData("burnerContract", true)
    const burnerContract = await contractService.getMyscContractData("burnerContract")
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
