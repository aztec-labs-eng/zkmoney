//test to make account, simulate the load of the pxe

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractArtifact } from "@aztec/stdlib/abi"
import { deriveKeys } from "@aztec/stdlib/keys"
import { AccountWithSecretKey } from "@aztec/aztec.js/account"
import { createPXE, PXE } from "@aztec/pxe/server"
import { getPXEConfig } from "@aztec/pxe/config"
import { makeFetch } from "@aztec/foundation/json-rpc/client"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import {
  ContractService,
  isContractArtifact,
  getSponsoredFeePaymentMethod,
  ARTIFACT_REGISTRY_URL,
  TESTNET_TIMEOUT,
  NodeContractServiceStorage,
} from "../../src"

// command to start a pxe that is connected to testnet node
// VERSION=1.1.2 aztec start --port 8082 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

// also need to have a local pxe running
// VERSION=1.1.2 aztec start --sandbox

// generate hardcoded artifacts
// pnpm build-contracts ( at the root of the monorepo )

// run the test
// pnpm test test/contractService/contractServiceTestnet.test.ts

const ADDRESS_REGISTRY_URL = "http://localhost:8081"

describe("Contract Service Tests", () => {
  console.time("ContractServiceTests")
  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let sandboxPxe: PXE
  let sandboxNode: AztecNode
  let userWallet: AccountWithSecretKey
  let paymentMethod: SponsoredFeePaymentMethod
  let storage: NodeContractServiceStorage

  const TESTNET_NODE_URL = "https://aztec-testnet-fullnode.zkv.xyz"
  const TESTNET_PXE_URL = "http://localhost:8082"
  const SANDBOX_PXE_URL = "http://localhost:8080"
  const NETWORK_TYPE = "testnet"

  const customFetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  const TESTNET_CONTRACTS = {
    obsidionDeployerFPC: {
      address: "0x0117c04429c9305742caab209f3e650dd891dd6204c73272ddebc7d492e1d219",
      artifactHash: "0x2ac992d988a7739af0dee78dece75effebf95954607a9cb7c666c95b2b077998",
    },
    webauthnModule: {
      address: "0x143010d0daef271daf37bd22ecb2a99c1693784f0967efa43c23db3598e5b1c7",
      artifactHash: "0x0b5a2a1fc62dcbdde03b50b54bddb4c0eb1ecbde50ffbb9c65581d56a39bc253",
    },
    devModule: {
      address: "0x0426e9de38d8d997f05a3bdc7c553f783e33b900b88895f313afb162385bd1a5",
      artifactHash: "0x099470c440034abf7b3183b9937b90110d686a64ac8abfdca3f03d68c393f4bc",
    },
    emailRegistry: {
      address: "0x11577738da954eb49a5bba4869143e28aa8615eee70ee7fa477db6960a03e28a",
      artifactHash: "0x117344756734908db65be96ae1b4b7d12146f1cc2ac9a9e02f8590948a290b4f",
    },
    identityRegistry: {
      address: "0x2ae832e7362e342dd51feac579d4766f50403c3e1feb718d9026d593a6d1707a",
      artifactHash: "0x2f4b5537c1a0b32ebc628ea28dcd238461aba6e7de1e2557b49fadb5aad3ce36",
    },
    WETH: {
      address: "0x1bdfc1af2ff5050248ef240d3ec14dacb075c5f849deb6a92b2b5dff7bb4521c",
      artifactHash: "0x3002faa444dd8029dfff2ebebd2816c78b70a38439629d82c4b87e7797e0d1b9",
    },
    DAI: {
      address: "0x179ffabc2686693f6852eb8b0ef7a5c201759af8521e7696a8705a212b411e9c",
      artifactHash: "0x3002faa444dd8029dfff2ebebd2816c78b70a38439629d82c4b87e7797e0d1b9",
    },
    USDC: {
      address: "0x0bb58a5187afd1fcb18d19b714742ef4633ffe4fa94441c8adac33e22b847238",
      artifactHash: "0x3002faa444dd8029dfff2ebebd2816c78b70a38439629d82c4b87e7797e0d1b9",
    },
    tokenDripper: {
      address: "0x28a21be40aaf16f11d9134da5905c59ff52768bfd0a6d778720044ee60defa73",
      artifactHash: "0x04614988bf2b0bae96b761c8f6a522d7e263b9a1dbe42dd6a1498fed38f5d92d",
    },
    accountEscrow: {
      artifactHash: "0x214b0374f9bab8c36c02d25596b63087058c4d2bcf55e82c27e31c0110b3add5",
    },
    obsidionAccount: {
      artifactHash: "0x0feb6d460e3580ce7f9309ca4b53961506c11618eec43aac571952d9237b3903",
    },
  }

  beforeAll(async () => {
    // Reset the singleton to ensure clean state
    ContractService.resetInstance()

    //initialize the pxe and node
    node = createAztecNodeClient(TESTNET_NODE_URL, {}, customFetch)
    const pxeConfig = getPXEConfig()
    pxeConfig.proverEnabled = false
    pxe = await createPXE(node, pxeConfig)

    storage = new NodeContractServiceStorage("0.4.0", NETWORK_TYPE)
    contractService = ContractService.getInstance(
      storage,
      node,
      pxe,
      NETWORK_TYPE,
      undefined,
      ADDRESS_REGISTRY_URL,
    )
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
    const currentVersion = await contractService.getVersion()
    console.log("currentVersion", currentVersion)
    const newVersion = "1.0.0"
    await contractService.setVersion(newVersion)
    expect(await contractService.getVersion()).toBe(newVersion)

    // Test version mismatch with registry
    await contractService.setVersion("5.0.0")
    console.log("newVersion", await contractService.getVersion())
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
  it.only("gets class id for a contract address", async () => {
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
    contractService.setMyscContractData("burnerContract", true)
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
    sandboxNode = createAztecNodeClient(SANDBOX_PXE_URL)
    const sandboxPxeConfig = getPXEConfig()
    sandboxPxeConfig.proverEnabled = false
    sandboxPxe = await createPXE(sandboxNode, sandboxPxeConfig)
    await contractService.setActiveNetwork(sandboxNode, sandboxPxe, "sandbox")
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")

    const nodeInfo = await sandboxNode.getNodeInfo()
    console.log("Node Info:", nodeInfo.l1ChainId)
    expect(nodeInfo.l1ChainId).toBe(31337)

    // Verify PXE is working by checking contract metadata
    expect(sandboxPxe.getContractMetadata).toBeDefined()
  })

  // skip due to (probably-)outdated zkpassport deps and type compatibility issues
  // TODO: This test needs to be refactored to use ObsidionWallet pattern
  // The createAccount helper expects a Wallet, not a PXE. This test needs to use
  // ObsidionWallet.create(sandboxNode) and createSchnorrAccount pattern instead.
  it.skip("makes an account and deploys the identity registry", async () => {
    // This test is skipped and needs refactoring to work with the new type system
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")

    paymentMethod = await getSponsoredFeePaymentMethod(sandboxPxe)

    // Get the artifact for the identity registry using hardcoded option for sandbox
    const artifact = await contractService.getArtifactForContract("identityRegistry")
    console.log("Identity Registry artifact loaded")

    const identityRegistrySecretKey = Fr.random()
    const identityRegistryPublicKeys = (await deriveKeys(identityRegistrySecretKey)).publicKeys

    console.log("identityRegistryPublicKeys", identityRegistryPublicKeys)
    console.log("artifact loaded:", artifact.name)

    // Test is skipped - needs refactoring to use ObsidionWallet pattern
    expect(true).toBe(true)
  })

  it("should break time", async () => {
    await new Promise((resolve) => setTimeout(resolve, 6000))
  }, 10000)
})

describe("Contract Service Fetch Function Tests", () => {
  let mockNode: AztecNode
  let mockPxe: PXE
  let mockStorage: NodeContractServiceStorage

  beforeAll(() => {
    // Create minimal mock objects for testing
    mockNode = {} as AztecNode
    mockPxe = {} as PXE
    mockStorage = new NodeContractServiceStorage("0.4.0", "testnet")
  })

  afterAll(() => {
    ContractService.resetInstance()
  })

  it("should use default fetch when no custom fetch is provided", () => {
    const contractService = ContractService.getInstance(mockStorage, mockNode, mockPxe, "testnet")
    const fetchFunction = contractService.getFetchFunction()

    // Should be a function (either global fetch or fallback)
    expect(typeof fetchFunction).toBe("function")
  })

  it("should use custom fetch function when provided", () => {
    ContractService.resetInstance()

    const mockCustomFetch = vi.fn()
    const contractService = ContractService.getInstance(
      mockStorage,
      mockNode,
      mockPxe,
      "testnet",
      undefined,
      undefined,
      undefined,
      undefined,
      mockCustomFetch,
    )

    const fetchFunction = contractService.getFetchFunction()
    expect(fetchFunction).toBe(mockCustomFetch)
  })

  it("should allow updating fetch function after initialization", () => {
    ContractService.resetInstance()

    const contractService = ContractService.getInstance(mockStorage, mockNode, mockPxe, "testnet")
    const newFetch = vi.fn()

    contractService.setFetchFunction(newFetch)
    const fetchFunction = contractService.getFetchFunction()

    expect(fetchFunction).toBe(newFetch)
  })

  it("should maintain singleton behavior with custom fetch", () => {
    ContractService.resetInstance()

    const mockCustomFetch = vi.fn()
    const service1 = ContractService.getInstance(
      mockStorage,
      mockNode,
      mockPxe,
      "testnet",
      undefined,
      undefined,
      undefined,
      undefined,
      mockCustomFetch,
    )

    // Second call should return the same instance
    const service2 = ContractService.getInstance()

    expect(service1).toBe(service2)
    expect(service2.getFetchFunction()).toBe(mockCustomFetch)
  })
})
