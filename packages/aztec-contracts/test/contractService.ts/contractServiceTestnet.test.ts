//test to make account, simulate the load of the pxe

import { beforeAll, describe, expect, it, vi } from "vitest"
import { ContractService } from "../../src/services"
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
} from "@aztec/aztec.js"
import { PXE } from "@aztec/aztec.js"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/index.js"
import {
  ADDRESS_REGISTRY_URL,
  ARTIFACT_REGISTRY_URL,
  TESTNET_TIMEOUT,
} from "../../src/utils/constants"
import { IdentityRegistryContract } from "../../src/artifacts/IdentityRegistry.js"
import { createAccount } from "../helper"

//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

//also need to have a local pxe running
// aztec --start sandbox

describe("Contract Service Tests", () => {
  console.time("ContractServiceTests")
  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let sandboxPxe: PXE
  let sandboxNode: AztecNode
  let userWallet: AccountWalletWithSecretKey
  let paymentMethod: SponsoredFeePaymentMethod

  const NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
  const REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
  const ARTIFACTS_URL = "https://artifacts.obsidion.xyz/contracts"
  const PXE_URL = "http://localhost:8081"
  const SANDBOX_PXE_URL = "http://localhost:8080"

  const NETWORK_TYPE = "testnet"

  const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  const TESTNET_ADDRESSES = {
    obsidionDeployerFPC: "0x19f8873315cad78e160bdcb686bcdc8bd3760ca215966b677b79ba2cfb68c1b5",
    obsidionDeployerFPCSigningKey:
      "0x2dbb89989632f9b6a06ab9569022947568dc9618056aab996b2c53f0295aaa83",
    webauthnModule: "0x2e993924cdc5b9d1566f2669969fd07d7b8035eb2ab8ee6fe737df72d8b567ae",
    devModule: "0x0763f606a2e3813914e0ee331b1ad6673e05216569c199b34e7c0549fb4a0e5f",
    ETH: "0x032407348a0f9decb2d4c68b1e3eebe2a7b48a48c7d30ca68fd47c0a321f80b4",
    DAI: "0x180a61bb33285a4d63d4db78705ccb2d564606946607eefc8f8a93950f8bd9b6",
    USDC: "0x07611aaf9ff6f0c8195b1bcd22f769b942ab5b3bc746ab05acfc36e817241c8b",
    fpcAddress: "0x19f8873315cad78e160bdcb686bcdc8bd3760ca215966b677b79ba2cfb68c1b5",
    emailRegistry: "0x16fd882c721c8219c17f6b4158801858e60627df488e808830e5697ad09b29bd",
    identityRegistry: "0x231bdeed811d5ac9dec82bf3fa1e6a8b813e2df26a9c5a8af61f277e4554d28f",
  }

  beforeAll(async () => {
    //initialize the pxe and node
    pxe = createPXEClient(PXE_URL)
    node = createAztecNodeClient(NODE_URL, {}, fetch)
    contractService = ContractService.getInstance(node, pxe, NETWORK_TYPE)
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

  it("fetches the data from the registry", async () => {
    const activeNetworkAddresses = await contractService.fetchAddressesForRegistry()
    console.log("Active network addresses:", activeNetworkAddresses)
    expect(activeNetworkAddresses).toBeDefined()
    if (activeNetworkAddresses) {
      console.log(
        "activeNetworkAddresses.obsidionDeployerFPC",
        activeNetworkAddresses.obsidionDeployerFPC,
      )
      expect(activeNetworkAddresses["testnet"].obsidionDeployerFPC).toBeDefined()
      expect(activeNetworkAddresses["testnet"].ETH).toBeDefined()
    }
  })

  it("fetches specific contract addresses", async () => {
    //obsidionDeployer
    const obsidionDeployerAddress = await contractService.getContractAddress("obsidionDeployerFPC")
    console.log("Obsidion Deployer Contract Address:", obsidionDeployerAddress)
    expect(obsidionDeployerAddress).toBeDefined()
    expect(
      obsidionDeployerAddress?.equals(
        AztecAddress.fromString(TESTNET_ADDRESSES.obsidionDeployerFPC),
      ),
    ).toBe(true)

    //webauthnModule
    const webauthnModuleAddress = await contractService.getContractAddress("webauthnModule")
    console.log("Webauthn Module Contract Address:", webauthnModuleAddress)
    expect(webauthnModuleAddress).toBeDefined()
    expect(
      webauthnModuleAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.webauthnModule)),
    ).toBe(true)

    //devModule
    const devModuleAddress = await contractService.getContractAddress("devModule")
    console.log("Dev Module Contract Address:", devModuleAddress)
    expect(devModuleAddress).toBeDefined()
    expect(devModuleAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.devModule))).toBe(
      true,
    )

    //emailRegistry
    const emailRegistryAddress = await contractService.getContractAddress("emailRegistry")
    console.log("Email Registry Contract Address:", emailRegistryAddress)
    expect(emailRegistryAddress).toBeDefined()
    expect(
      emailRegistryAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.emailRegistry)),
    ).toBe(true)

    //identityRegistry
    const identityRegistryAddress = await contractService.getContractAddress("identityRegistry")
    console.log("Identity Registry Contract Address:", identityRegistryAddress)
    expect(
      identityRegistryAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.identityRegistry)),
    ).toBe(true)

    //tokens.ETH
    const ethTokenAddress = await contractService.getContractAddress("ETH")
    console.log("ETH Token Address:", ethTokenAddress)
    expect(ethTokenAddress).toBeDefined()
    expect(ethTokenAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.ETH))).toBe(true)

    //tokens.DAI
    const daiTokenAddress = await contractService.getContractAddress("DAI")
    console.log("DAI Token Address:", daiTokenAddress)
    expect(daiTokenAddress).toBeDefined()
    expect(daiTokenAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.DAI))).toBe(true)

    //tokens.USDC
    const usdcTokenAddress = await contractService.getContractAddress("USDC")
    console.log("USDC Token Address:", usdcTokenAddress)
    expect(usdcTokenAddress).toBeDefined()
    expect(usdcTokenAddress?.equals(AztecAddress.fromString(TESTNET_ADDRESSES.USDC))).toBe(true)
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

    ethTokenClassId = await contractService.getClassIdForContract("ETH")
    console.log("ETH Token Class ID:", ethTokenClassId)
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

    const ethTokenClassId2 = await contractService.getClassIdForContract("ETH")
    console.log("ETH Token Class ID:", ethTokenClassId2)
    expect(ethTokenClassId2).toBe(ethTokenClassId)

    const daiTokenClassId2 = await contractService.getClassIdForContract("DAI")
    console.log("DAI Token Class ID:", daiTokenClassId2)
    expect(daiTokenClassId2).toBe(daiTokenClassId)

    const usdcTokenClassId2 = await contractService.getClassIdForContract("USDC")
    console.log("USDC Token Class ID:", usdcTokenClassId2)
    expect(usdcTokenClassId2).toBe(usdcTokenClassId)
  })

  it("gets the artifact for a contract by reading hardcoded artifacts", async () => {
    // clear
    contractService.clearArtifactCache()

    const options = {
      type: "hardcoded" as const,
    }
    const obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
      "obsidionDeployerFPC",
      options,
    )
    // console.log("Obsidion Deployer FPC Artifact:", obsidionDeployerFPCArtifact)
    expect(obsidionDeployerFPCArtifact).toBeInstanceOf(Object)
    expect(obsidionDeployerFPCArtifact).toHaveProperty("functions")

    const webauthnModuleArtifact = await contractService.getArtifactForContract(
      "webauthnModule",
      options,
    )
    // console.log("Webauthn Module Artifact:", webauthnModuleArtifact)
    expect(webauthnModuleArtifact).toBeInstanceOf(Object)
    expect(webauthnModuleArtifact).toHaveProperty("functions")

    const identityRegistryArtifact = await contractService.getArtifactForContract(
      "identityRegistry",
      options,
    )
    //console.log("Identity Registry Artifact:", identityRegistryArtifact)
    expect(identityRegistryArtifact).toBeInstanceOf(Object)
    expect(identityRegistryArtifact).toHaveProperty("functions")

    const emailRegistryArtifact = await contractService.getArtifactForContract(
      "emailRegistry",
      options,
    )
    //console.log("Email Registry Artifact:", emailRegistryArtifact)
    expect(emailRegistryArtifact).toBeInstanceOf(Object)
    expect(emailRegistryArtifact).toHaveProperty("functions")

    const devModuleArtifact = await contractService.getArtifactForContract("devModule", options)
    // console.log("Dev Module Artifact:", devModuleArtifact)
    expect(devModuleArtifact).toBeInstanceOf(Object)
    expect(devModuleArtifact).toHaveProperty("functions")

    //this artifact is not stored, this is ok
    // const burnerContractArtifact = await contractService.getArtifactForContract("burnerContract")
    // console.log("Burner Contract Artifact:", burnerContractArtifact)
    // expect(burnerContractArtifact).toBeInstanceOf(Object)
    // expect(burnerContractArtifact).toHaveProperty('functions')

    // const fpcAddressArtifact = await contractService.getArtifactForContract("fpcAddress")
    // //console.log("FPC Address Artifact:", fpcAddressArtifact)
    // expect(fpcAddressArtifact).toBeInstanceOf(Object)
    // expect(fpcAddressArtifact).toHaveProperty('functions')

    const ethTokenAddressArtifact = await contractService.getArtifactForContract("ETH", options)
    expect(ethTokenAddressArtifact).toBeInstanceOf(Object)
    expect(ethTokenAddressArtifact).toHaveProperty("functions")

    const daiTokenAddressArtifact = await contractService.getArtifactForContract("DAI", options)
    expect(daiTokenAddressArtifact).toBeInstanceOf(Object)
    expect(daiTokenAddressArtifact).toHaveProperty("functions")

    const usdcTokenArtifact = await contractService.getArtifactForContract("USDC", options)
    expect(usdcTokenArtifact).toBeInstanceOf(Object)
    expect(usdcTokenArtifact).toHaveProperty("functions")
  })

  let obsidionDeployerFPCArtifact: ContractArtifact
  let webauthnModuleArtifact: ContractArtifact
  let identityRegistryArtifact: ContractArtifact
  let emailRegistryArtifact: ContractArtifact
  let devModuleArtifact: ContractArtifact
  let usdcTokenArtifact: ContractArtifact

  it("gets the artifact for a contract by fetching from the registry", async () => {
    obsidionDeployerFPCArtifact = await contractService.getArtifactForContract(
      "obsidionDeployerFPC",
    )
    // console.log("Obsidion Deployer FPC Artifact:", obsidionDeployerFPCArtifact)
    expect(obsidionDeployerFPCArtifact).toBeInstanceOf(Object)
    expect(obsidionDeployerFPCArtifact).toHaveProperty("functions")

    webauthnModuleArtifact = await contractService.getArtifactForContract("webauthnModule")
    // console.log("Webauthn Module Artifact:", webauthnModuleArtifact)
    expect(webauthnModuleArtifact).toBeInstanceOf(Object)
    expect(webauthnModuleArtifact).toHaveProperty("functions")

    identityRegistryArtifact = await contractService.getArtifactForContract("identityRegistry")
    //console.log("Identity Registry Artifact:", identityRegistryArtifact)
    expect(identityRegistryArtifact).toBeInstanceOf(Object)
    expect(identityRegistryArtifact).toHaveProperty("functions")

    emailRegistryArtifact = await contractService.getArtifactForContract("emailRegistry")
    //console.log("Email Registry Artifact:", emailRegistryArtifact)
    expect(emailRegistryArtifact).toBeInstanceOf(Object)
    expect(emailRegistryArtifact).toHaveProperty("functions")

    devModuleArtifact = await contractService.getArtifactForContract("devModule")
    // console.log("Dev Module Artifact:", devModuleArtifact)
    expect(devModuleArtifact).toBeInstanceOf(Object)
    expect(devModuleArtifact).toHaveProperty("functions")

    usdcTokenArtifact = await contractService.getArtifactForContract("USDC")
    expect(usdcTokenArtifact).toBeInstanceOf(Object)
    expect(usdcTokenArtifact).toHaveProperty("functions")
  })

  it("gets the artifact contract, make sure it is cached", async () => {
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

  // registerAllContracts

  it("registers all contracts", async () => {
    await contractService.registerAllContracts()

    const deployerAddr = AztecAddress.fromString(TESTNET_ADDRESSES.obsidionDeployerFPC)

    const registeredAccounts = await pxe.getRegisteredAccounts()
    let isRegistered = false
    for (const account of registeredAccounts) {
      console.log("account", account.toString())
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
      AztecAddress.fromString(TESTNET_ADDRESSES.webauthnModule),
    )
    console.log("webauthnModuleContractMetadata", webauthnModuleContractMetadata)
    expect(webauthnModuleContractMetadata.contractInstance).toBeDefined()

    const identityRegistryContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_ADDRESSES.identityRegistry),
    )
    console.log("identityRegistryContractMetadata", identityRegistryContractMetadata)
    expect(identityRegistryContractMetadata.contractInstance).toBeDefined()

    const emailRegistryContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_ADDRESSES.emailRegistry),
    )
    console.log("emailRegistryContractMetadata", emailRegistryContractMetadata)
    expect(emailRegistryContractMetadata.contractInstance).toBeDefined()

    const devModuleContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_ADDRESSES.devModule),
    )
    console.log("devModuleContractMetadata", devModuleContractMetadata)
    expect(devModuleContractMetadata.contractInstance).toBeDefined()

    const usdcContractMetadata = await pxe.getContractMetadata(
      AztecAddress.fromString(TESTNET_ADDRESSES.USDC),
    )
    console.log("usdcContractMetadata", usdcContractMetadata)
    expect(usdcContractMetadata.contractInstance).toBeDefined()

    // TODO: Below two tests fail as ETH and DAI's artifact is not stored in the registry

    // const ethContractMetadata = await pxe.getContractMetadata(
    //   AztecAddress.fromString(TESTNET_ADDRESSES.ETH),
    // )
    // console.log("ethContractMetadata", ethContractMetadata)

    // expect(ethContractMetadata.contractInstance).toBeDefined()

    // const daiContractMetadata = await pxe.getContractMetadata(
    //   AztecAddress.fromString(TESTNET_ADDRESSES.DAI),
    // )
    // console.log("daiContractMetadata", daiContractMetadata)
    // expect(daiContractMetadata.contractInstance).toBeDefined()
  })

  // setContractAddress

  // see if we can use this directly to call contract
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

  it("makes an account and deploys the identity registry", async () => {
    const { wallet: userWalletah } = await createAccount(sandboxPxe)
    userWallet = userWalletah
    //make sure we are using the sandbox pxe
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")

    paymentMethod = await getSponsoredFeePaymentMethod(sandboxPxe)
    expect(userWallet).toBeDefined()

    // Get the artifact for the identity registry
    const artifact = await contractService.getArtifactForContract("identityRegistry")
    console.log("Identity Registry artifact loaded")

    const identityRegistrySecretKey = Fr.random()
    const identityRegistryPublicKeys = (await deriveKeys(identityRegistrySecretKey)).publicKeys

    // Deploy with the artifact
    const contract = IdentityRegistryContract.deployWithPublicKeys(
      identityRegistryPublicKeys,
      userWallet,
      userWallet.getAddress(),
      artifact,
    )

    // Use send() with correct fee format
    const tx = contract.send({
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
    await expect(
      identityRegistryInstance.methods
        .remove_zkID_with_address()
        .send({
          fee: { paymentMethod },
        })
        .wait(),
    ).rejects.toThrowError("No zkID found for address")
  })

  console.timeEnd("ContractServiceTests")
})
