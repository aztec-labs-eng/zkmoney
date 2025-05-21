//test to make account, simulate the load of the pxe

import { beforeAll, describe, expect, it, vi } from "vitest"
import { ContractService, NodeContractServiceStorage } from "../../src/services"
import {
  AccountWalletWithSecretKey,
  AztecNode,
  ContractArtifact,
  createAztecNodeClient,
  createPXEClient,
  deriveKeys,
  Fr,
  makeFetch,
  Wallet,
} from "@aztec/aztec.js"
import { PXE } from "@aztec/aztec.js"
import { NoirCompiledContract } from "@aztec/aztec.js"
import { createAccount } from "../helper"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/index.js"
import { EmailRegistryContract } from "../../src/artifacts/EmailRegistry"
import { TESTNET_TIMEOUT } from "../../src/utils/constants"
import { IdentityRegistryContract } from "../../src/artifacts/IdentityRegistry"

//command to start a pxe that is connected to testnet node
// aztec start --port 8081 --pxe --pxe.nodeUrl=https://aztec-alpha-testnet-fullnode.zkv.xyz --l1-chain-id 11155111 --l1-rpc-urls=https://eth-sepolia.public.blastapi.io

//also need to have a local pxe running
// aztec --start sandbox

describe("Contract Service Tests", () => {
  let contractService: ContractService
  let pxe: PXE
  let node: AztecNode
  let sandboxPxe: PXE
  let sandboxNode: AztecNode
  let userWallet: AccountWalletWithSecretKey
  let paymentMethod: SponsoredFeePaymentMethod
  let storage: NodeContractServiceStorage

  const NODE_URL = "https://aztec-alpha-testnet-fullnode.zkv.xyz"
  const REGISTRY_URL = "https://registry.obsidion.xyz/addresses"
  const ARTIFACTS_URL = "https://artifacts.obsidion.xyz/contracts"
  const PXE_URL = "http://localhost:8081"
  const SANDBOX_PXE_URL = "http://localhost:8080"

  const NETWORK_TYPE = "testnet"

  const fetch = makeFetch([1, 1, 1, 2, 4, 8], false)

  const ACTIVE_NETWORK_ADDRESSES = {
    obsidionDeployerFPC: "0x19f8873315cad78e160bdcb686bcdc8bd3760ca215966b677b79ba2cfb68c1b5",
    obsidionDeployerFPCSigningKey:
      "0x2dbb89989632f9b6a06ab9569022947568dc9618056aab996b2c53f0295aaa83",
    webauthnModule: "0x2e993924cdc5b9d1566f2669969fd07d7b8035eb2ab8ee6fe737df72d8b567ae",
    devModule: "0x0763f606a2e3813914e0ee331b1ad6673e05216569c199b34e7c0549fb4a0e5f",
    tokens: {
      ETH: "0x032407348a0f9decb2d4c68b1e3eebe2a7b48a48c7d30ca68fd47c0a321f80b4",
      DAI: "0x180a61bb33285a4d63d4db78705ccb2d564606946607eefc8f8a93950f8bd9b6",
      USDC: "0x2ab7cf582347c8a2834e0faf98339372118275997e14c5a77054bb345362e878",
    },
    fpcAddress: "0x19f8873315cad78e160bdcb686bcdc8bd3760ca215966b677b79ba2cfb68c1b5",
    emailRegistry: "0x16fd882c721c8219c17f6b4158801858e60627df488e808830e5697ad09b29bd",
    identityRegistry: "0x231bdeed811d5ac9dec82bf3fa1e6a8b813e2df26a9c5a8af61f277e4554d28f",
    burnerContract: true,
  }

  beforeAll(async () => {
    //initialize the pxe and node
    pxe = createPXEClient(PXE_URL)
    node = createAztecNodeClient(NODE_URL, {}, fetch)
    sandboxPxe = createPXEClient(SANDBOX_PXE_URL)
    storage = new NodeContractServiceStorage("sandbox")
    contractService = ContractService.getInstance(storage, node, pxe)
  })

  it("should create a contract service instance", async () => {
    expect(contractService).toBeDefined()
  })

  it("gets the active network", async () => {
    const network = contractService.getActiveNetwork()
    console.log("network", network)
    expect(network).toBe(NETWORK_TYPE)
  })

  it("gets the node url", async () => {
    const nodeUrl = contractService.getNodeUrl()
    console.log("nodeUrl", nodeUrl)
    expect(nodeUrl).toBe(NODE_URL)
  })

  it("fetches the data from the registry", async () => {
    const activeNetworkAddresses = await contractService.fetchRegistry()
    console.log("Active network addresses:", activeNetworkAddresses)
    expect(activeNetworkAddresses).toBeDefined()
    expect(activeNetworkAddresses.obsidionDeployerFPC).toBeDefined()
    expect(activeNetworkAddresses.tokens).toBeDefined()
    expect(activeNetworkAddresses.tokens.ETH).toBeDefined()
  })

  it("fetches specific contract addresses", async () => {
    //obsidionDeployer
    const obsidionDeployerAddress = await contractService.fetchSpecificContractAddress(
      "obsidionDeployerFPC",
    )
    console.log("Obsidion Deployer Contract Address:", obsidionDeployerAddress)
    expect(obsidionDeployerAddress).toBe(ACTIVE_NETWORK_ADDRESSES.obsidionDeployerFPC)

    //webauthnModule
    const webauthnModuleAddress = await contractService.fetchSpecificContractAddress(
      "webauthnModule",
    )
    console.log("Webauthn Module Contract Address:", webauthnModuleAddress)
    expect(webauthnModuleAddress).toBe(ACTIVE_NETWORK_ADDRESSES.webauthnModule)

    //devModule
    const devModuleAddress = await contractService.fetchSpecificContractAddress("devModule")
    console.log("Dev Module Contract Address:", devModuleAddress)
    expect(devModuleAddress).toBe(ACTIVE_NETWORK_ADDRESSES.devModule)

    //emailRegistry
    const emailRegistryAddress = await contractService.fetchSpecificContractAddress("emailRegistry")
    console.log("Email Registry Contract Address:", emailRegistryAddress)
    expect(emailRegistryAddress).toBe(ACTIVE_NETWORK_ADDRESSES.emailRegistry)

    //identityRegistry
    const identityRegistryAddress = await contractService.fetchSpecificContractAddress(
      "identityRegistry",
    )
    console.log("Identity Registry Contract Address:", identityRegistryAddress)
    expect(identityRegistryAddress).toBe(ACTIVE_NETWORK_ADDRESSES.identityRegistry)

    //burnerContract
    const burnerContractAddressInitialized = await contractService.fetchSpecificContractAddress(
      "burnerContract",
    )
    console.log("Burner Contract Address:", burnerContractAddressInitialized)
    expect(burnerContractAddressInitialized).toBe(ACTIVE_NETWORK_ADDRESSES.burnerContract)

    //fpcAddress
    const fpcAddress = await contractService.fetchSpecificContractAddress("fpcAddress")
    console.log("FPC Address:", fpcAddress)
    expect(fpcAddress).toBe(ACTIVE_NETWORK_ADDRESSES.fpcAddress)

    //tokens
    const tokens = await contractService.fetchSpecificContractAddress("tokens")
    console.log("Tokens:", tokens)
    expect(tokens).toStrictEqual(ACTIVE_NETWORK_ADDRESSES.tokens)

    //tokens.ETH
    const ethTokenAddress = await contractService.fetchSpecificContractAddress("tokens.ETH")
    console.log("ETH Token Address:", ethTokenAddress)
    expect(ethTokenAddress).toBe(ACTIVE_NETWORK_ADDRESSES.tokens.ETH)

    //tokens.DAI
    const daiTokenAddress = await contractService.fetchSpecificContractAddress("tokens.DAI")
    console.log("DAI Token Address:", daiTokenAddress)
    expect(daiTokenAddress).toBe(ACTIVE_NETWORK_ADDRESSES.tokens.DAI)

    //tokens.USDC
    const usdcTokenAddress = await contractService.fetchSpecificContractAddress("tokens.USDC")
    console.log("USDC Token Address:", usdcTokenAddress)
    expect(usdcTokenAddress).toBe(ACTIVE_NETWORK_ADDRESSES.tokens.USDC)
  })

  it("loads the contract addresses from the registry", async () => {
    //the idea is that they should be cached and then can be loaded from here
    const contractAddresses = await contractService.loadContractAddresses()
    console.log("Contract Addresses:", contractAddresses)
    expect(contractAddresses).toBeDefined()
    expect(contractAddresses.obsidionDeployerFPC).toBeDefined()
    expect(contractAddresses.tokens).toBeDefined()
    expect(contractAddresses.tokens.ETH).toBeDefined()
  })

  it("loads a specific contract address", async () => {
    const obsidionDeployerAddress = await contractService.loadSpecificContractAddress(
      "obsidionDeployerFPC",
    )
    console.log("Obsidion Deployer Contract Address:", obsidionDeployerAddress)
    expect(obsidionDeployerAddress).toBe(ACTIVE_NETWORK_ADDRESSES.obsidionDeployerFPC)

    const webauthnModuleAddress = await contractService.loadSpecificContractAddress(
      "webauthnModule",
    )
    console.log("Webauthn Module Contract Address:", webauthnModuleAddress)
    expect(webauthnModuleAddress).toBe(ACTIVE_NETWORK_ADDRESSES.webauthnModule)

    const devModuleAddress = await contractService.loadSpecificContractAddress("devModule")
    console.log("Dev Module Contract Address:", devModuleAddress)
    expect(devModuleAddress).toBe(ACTIVE_NETWORK_ADDRESSES.devModule)

    const ethTokenAddress = await contractService.loadSpecificContractAddress("tokens.ETH")
    console.log("ETH Token Address:", ethTokenAddress)
    expect(ethTokenAddress).toBe(ACTIVE_NETWORK_ADDRESSES.tokens.ETH)

    const daiTokenAddress = await contractService.loadSpecificContractAddress("tokens.DAI")
    console.log("DAI Token Address:", daiTokenAddress)
    expect(daiTokenAddress).toBe(ACTIVE_NETWORK_ADDRESSES.tokens.DAI)
  })

  let obsidionDeployerFPCClassId: string
  let webauthnModuleClassId: string
  let identityRegistryClassId: string
  let emailRegistryClassId: string
  let ethTokenClassId: string
  let daiTokenClassId: string
  let usdcTokenClassId: string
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

    ethTokenClassId = await contractService.getClassIdForContract("tokens.ETH")
    console.log("ETH Token Class ID:", ethTokenClassId)
    expect(ethTokenClassId).toBeDefined()

    daiTokenClassId = await contractService.getClassIdForContract("tokens.DAI")
    console.log("DAI Token Class ID:", daiTokenClassId)
    expect(daiTokenClassId).toBeDefined()

    usdcTokenClassId = await contractService.getClassIdForContract("tokens.USDC")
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

    const ethTokenClassId2 = await contractService.getClassIdForContract("tokens.ETH")
    console.log("ETH Token Class ID:", ethTokenClassId2)
    expect(ethTokenClassId2).toBe(ethTokenClassId)

    const daiTokenClassId2 = await contractService.getClassIdForContract("tokens.DAI")
    console.log("DAI Token Class ID:", daiTokenClassId2)
    expect(daiTokenClassId2).toBe(daiTokenClassId)

    const usdcTokenClassId2 = await contractService.getClassIdForContract("tokens.USDC")
    console.log("USDC Token Class ID:", usdcTokenClassId2)
    expect(usdcTokenClassId2).toBe(usdcTokenClassId)
  })

  let obsidionDeployerFPCArtifact: ContractArtifact
  let webauthnModuleArtifact: ContractArtifact
  let identityRegistryArtifact: ContractArtifact
  let emailRegistryArtifact: ContractArtifact
  let devModuleArtifact: ContractArtifact
  let usdcTokenArtifact: ContractArtifact

  it("gets the artifact for a contract", async () => {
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

    //this artifact is not stored, this is ok
    // const burnerContractArtifact = await contractService.getArtifactForContract("burnerContract")
    // console.log("Burner Contract Artifact:", burnerContractArtifact)
    // expect(burnerContractArtifact).toBeInstanceOf(Object)
    // expect(burnerContractArtifact).toHaveProperty('functions')

    // const fpcAddressArtifact = await contractService.getArtifactForContract("fpcAddress")
    // //console.log("FPC Address Artifact:", fpcAddressArtifact)
    // expect(fpcAddressArtifact).toBeInstanceOf(Object)
    // expect(fpcAddressArtifact).toHaveProperty('functions')

    //we only have the USDC artifact stored
    // const ethTokenAddressArtifact = await contractService.getArtifactForContract("tokens.ETH")
    // console.log("ETH Token Address Artifact:", ethTokenAddressArtifact)
    // expect(ethTokenAddressArtifact).toBeInstanceOf(Object)
    // expect(ethTokenAddressArtifact).toHaveProperty('functions')

    //this is not stored, we only have the USDC artifact stored
    // const daiTokenAddressArtifact = await contractService.getArtifactForContract("tokens.DAI")
    // expect(daiTokenAddressArtifact).toBeInstanceOf(Object)
    // expect(daiTokenAddressArtifact).toHaveProperty('functions')

    usdcTokenArtifact = await contractService.getArtifactForContract("tokens.USDC")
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

    const usdcTokenArtifact2 = await contractService.getArtifactForContract("tokens.USDC")
    expect(usdcTokenArtifact2).toBe(usdcTokenArtifact)
    expect(consoleSpy).toHaveBeenCalledWith("Using cached artifact for tokens.USDC")
    consoleSpy.mockRestore()
  })

  //get contract instance
  // see if we can use this directly to call contract
  it("switches to sandbox network", async () => {
    await contractService.setActiveNetwork("sandbox")
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("sandbox")
    const nodeUrl = contractService.getNodeUrl()
    console.log("Node URL:", nodeUrl)
    expect(nodeUrl).toBe(SANDBOX_PXE_URL)
  })

  it("makes an account and deploys the identity registry", async () => {
    const { wallet: userWalletah } = await createAccount(sandboxPxe)
    userWallet = userWalletah
    //make sure we are using the sandbox pxe
    const activeNetwork = await contractService.getActiveNetwork()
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
    const tx = await contract.send({
      fee: { paymentMethod },
    })
    const receipt = await tx.deployed({ timeout: TESTNET_TIMEOUT })
    expect(receipt).toBeDefined()

    const contractAddress = receipt.address
    expect(contractAddress).toBeDefined()

    const identityRegistryInstance = await contractService.getContractWithArtifactandAddress(
      contractAddress,
      userWallet,
      artifact,
    )
    expect(identityRegistryInstance).toBeDefined()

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

  it("switched to testnet", async () => {
    await contractService.setActiveNetwork("testnet")
    const activeNetwork = contractService.getActiveNetwork()
    console.log("Active Network:", activeNetwork)
    expect(activeNetwork).toBe("testnet")
  })

  //what now, see what is not covered
  //need to test registering the contracts
  //this returns an error atm that breaks everything, lets assume that the code is
  //correct for now as it worked in the past and that these are node errors
  //that will be fixed in the future.
  it("registers the obsidion deployer account", async () => {
    await contractService.registerObsidionDeployerAccount()
  })

  it("registers a specific contract", async () => {
    //register the emailRegistry contract
    const address = await contractService.registerContractWithName("emailRegistry")
    console.log("Email Registry Address:", address)
    if (!address) {
      throw new Error("Email Registry address is undefined")
    }
    expect(address).toBeDefined()
    expect(address.toString()).toBe(ACTIVE_NETWORK_ADDRESSES.emailRegistry)
  })
})
