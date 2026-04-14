import { FPCManager } from "../src/FPCManager.js"
import { it, describe, expect } from "vitest"
import {
  DEFAULT_CONTRACTS,
  getSponsoredFPCInstance,
  ObsidionAccountContract,
  ObsidionFeeJuicePaymentMethod,
  FPCPaymentType,
  EcdsaK256ModuleContract,
  getSponsoredFeePaymentMethod,
} from "@obsidion/sdk"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxStatus } from "@aztec/stdlib/tx"
import dotenv from "dotenv"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
dotenv.config()

// Testing the FPCManager class which will be used to deploy infrastructure contracts
// using a Schnorr admin account.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18 - sandbox has limited fee juice
const TEST_ADMIN_SECRET = Fr.random() // Generate a random secret for testing

describe("Fee Wallet Initialization", () => {
  let feeWallet: FPCManager
  let ecdsaK256AuthAddress: AztecAddress
  let ecdsaK256ModuleInstance: ContractInstanceWithAddress
  let ecdsaK256ModuleArtifact: ContractArtifact
  let ourSponsoredFPCAddress: AztecAddress
  let sponsoredFPCPaymentMethod: FeePaymentMethod
  let obsidionFeePaymentMethod: ObsidionFeeJuicePaymentMethod
  let FPCInstance: ContractInstanceWithAddress
  let FPCArtifact: ContractArtifact
  let contractService: any // Using 'any' due to dist/src module type mismatch

  it(" initialize the fee wallet", async () => {
    feeWallet = await FPCManager.create({
      adminSecretKey: TEST_ADMIN_SECRET,
    })
    expect(feeWallet.isReady()).toBeTruthy()

    // Register SponsoredFPC for block advancement in tests
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await feeWallet.getWallet().pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })

    sponsoredFPCPaymentMethod = await getSponsoredFeePaymentMethod(feeWallet.getWallet().pxe)
  }, 60000)

  it(" get the address of the admin account", async () => {
    const accounts = await feeWallet.getWallet().getAccounts()
    const adminAccount = accounts[0].item
    expect(adminAccount).toBeDefined()

    //get the account
    const account = feeWallet.getDeployerAccount()
    expect(account).toBeDefined()
    expect(account.getAddress()).toBe(adminAccount)
  })

  it("deploys out own sponsored FPC", async () => {
    const ourFPC = await feeWallet.deploySponsoredFPC({
      from: feeWallet.getDeployerAccount().getAddress(),
      fee: {
        paymentMethod: sponsoredFPCPaymentMethod,
      },
    })
    FPCInstance = ourFPC.instance
    FPCArtifact = ourFPC.artifact
    expect(ourFPC).toBeDefined()

    ourSponsoredFPCAddress = feeWallet.getSponsoredFPCAddress()
    expect(ourSponsoredFPCAddress).toEqual(ourFPC.address)
  })

  it(" get some fee juice", async () => {
    // Get initial L2 balance
    const deployerAccount = feeWallet.getDeployerAccount()
    const bridgeHandler = feeWallet.getBridgeHandler()

    const balanceBefore = await bridgeHandler.getL2Balance(
      ourSponsoredFPCAddress,
      deployerAccount.getAddress(),
    )
    console.log("L2 balance before:", balanceBefore.toString())

    // Bridge fee juice from L1 to L2
    await feeWallet.getFeeJuiceAndDeploy(
      FEE_JUICE_AMOUNT,
      true,
      ourSponsoredFPCAddress,
      sponsoredFPCPaymentMethod,
    )

    // Verify balance increased
    const balanceAfter = await bridgeHandler.getL2Balance(
      ourSponsoredFPCAddress,
      deployerAccount.getAddress(),
    )
    console.log("L2 balance after:", balanceAfter.toString())
    expect(balanceAfter).toBe(balanceBefore + FEE_JUICE_AMOUNT)
  })

  it("tops the sponsor FPC with fee juice", async () => {
    obsidionFeePaymentMethod = new ObsidionFeeJuicePaymentMethod(
      ourSponsoredFPCAddress,
      GasSettings.default({
        maxFeesPerGas: (await feeWallet.getWallet().node.getCurrentMinFees()).mul(1.5),
      }),
    )
    const tx = await feeWallet.topFPCWithFeeJuice(
      FEE_JUICE_AMOUNT,
      ourSponsoredFPCAddress,
      true,
      obsidionFeePaymentMethod,
    )
    console.log("tx: ", tx)
    expect(tx).toBeGreaterThan(0n)
  })

  // Disappointingly, this only works with one pxe running, cannot create multiple pxe instances and test this.
  it(" deploys the authenticator contract and publishes ObsidionAccount class", async () => {
    contractService = feeWallet.getContractService()
    expect(contractService).toBeDefined()

    const deployOption = {
      from: feeWallet.getDeployerAccount().getAddress(),
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(
          ourSponsoredFPCAddress,
          GasSettings.default({
            maxFeesPerGas: (await feeWallet.getWallet().node.getCurrentMinFees()).mul(1.5),
          }),
        ),
      },
    }

    // Deploy EcdsaK256Module directly using the contract
    const ecdsaK256Artifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.ecdsaK256Module,
    )
    const ecdsaAuthenticatorContract = await EcdsaK256ModuleContract.deploy(
      feeWallet.getWallet(),
      ecdsaK256Artifact,
    ).send(deployOption)

    expect(ecdsaAuthenticatorContract).toBeDefined()
    ecdsaK256AuthAddress = ecdsaAuthenticatorContract.contract.address

    // Capture the ECDSA module instance and artifact for registration on other PXEs
    ecdsaK256ModuleInstance = (await feeWallet
      .getWallet()
      .pxe.getContractInstance(ecdsaK256AuthAddress))!
    ecdsaK256ModuleArtifact = ecdsaK256Artifact

    // Set the address in the contract service
    await contractService.setContractAddress(
      DEFAULT_CONTRACTS.ecdsaK256Module,
      ecdsaK256AuthAddress,
    )

    // Deploy an obsidion account class
    const accountArtifact = await feeWallet
      .getContractService()
      .getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount)
    const publicClass = await ObsidionAccountContract.deploy(
      feeWallet.getWallet(),
      accountArtifact,
    ).send(deployOption)
    expect(publicClass).toBeDefined()

    console.log("EcdsaK256Module deployed at:", ecdsaK256AuthAddress.toString())
  })

  it("should expose service instances via getters", async () => {
    const fpcDeployer = feeWallet.getFPCDeployer()
    const bridgeHandler = feeWallet.getBridgeHandler()

    expect(fpcDeployer).toBeDefined()
    expect(bridgeHandler).toBeDefined()

    // Verify they're functional
    const l1Balance = await bridgeHandler.getL1Balance()
    expect(l1Balance).toBeDefined()
    console.log("L1 Balance:", l1Balance.toString())
  })

  it("should register and get Aztec's existing Sponsored FPC", async () => {
    const fpcDeployer = feeWallet.getFPCDeployer()
    const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()

    expect(paymentMethod).toBeDefined()
    // SponsoredFeePaymentMethod doesn't expose getPaymentContract(), get address from getSponsoredFPCInstance
    const { getSponsoredFPCInstance } = await import("@obsidion/sdk")
    const fpcInstance = await getSponsoredFPCInstance()
    expect(fpcInstance.address).toBeDefined()
    console.log("Aztec's Sponsored FPC address:", fpcInstance.address.toString())
  })

  it("should deploy our own Sponsored FPC with full funding flow", async () => {
    // First get Aztec's existing FPC for bootstrapping
    const existingPaymentMethod = await feeWallet
      .getFPCDeployer()
      .registerAndGetExistingSponsoredFPC()

    const ourFPC = await feeWallet.deploySponsoredFPCWithFunding({
      network: "sandbox",
      existingSponsoredPaymentMethod: existingPaymentMethod,
      feeJuiceAmount: FEE_JUICE_AMOUNT,
    })

    expect(ourFPC).toBeDefined()
    expect(ourFPC.address).toBeDefined()
    expect(ourFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)

    // Verify we can get the address
    const fpcAddress = feeWallet.getSponsoredFPCAddress()
    expect(fpcAddress).toEqual(ourFPC.address)

    // Verify balance
    const balance = await feeWallet.getFPCBalance(ourFPC.address)

    expect(balance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    console.log("Our Sponsored FPC balance:", balance.toString())
  }, 300000)
})
