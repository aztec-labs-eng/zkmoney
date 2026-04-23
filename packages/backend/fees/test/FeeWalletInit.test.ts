import { FPCManager } from "../src/FPCManager.js"
import { it, describe, expect } from "vitest"
import {
  DEFAULT_CONTRACTS,
  ObsidionAccountContract,
  ObsidionFeeJuicePaymentMethod,
  FPCPaymentType,
  getSponsoredFeePaymentMethod,
  Network,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import dotenv from "dotenv"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
dotenv.config()

// Testing the FPCManager class which will be used to deploy infrastructure contracts
// using a Schnorr admin account.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1e18 - sandbox has limited fee juice
const TEST_ADMIN_SECRET = Fr.random() // Generate a random secret for testing

describe("Fee Manager Initialization", () => {
  let feeManager: FPCManager
  let ourSponsoredFPCAddress: AztecAddress
  let sponsoredFPCPaymentMethod: FeePaymentMethod
  let obsidionFeePaymentMethod: ObsidionFeeJuicePaymentMethod
  let FPCInstance: ContractInstanceWithAddress
  let FPCArtifact: ContractArtifact
  let contractService: any // Using 'any' due to dist/src module type mismatch

  it(" initialize the fee manager", async () => {
    // Use custom SponsoredFPC address if set (sandbox may differ from deterministic address)
    const sponsoredFpcAddress = process.env.SPONSORED_FPC_ADDRESS || undefined

    feeManager = await FPCManager.create({
      adminSecretKey: TEST_ADMIN_SECRET,
      sponsoredFpcAddress,
      // Isolate PXE LMDB per test file so another file's lifecycle (close,
      // resize, etc.) can't invalidate our env pointer mid-flight.
      dataDirectory: `pxe-test-FeeWalletInit-${Date.now()}`,
    })
    expect(feeManager.isReady()).toBeTruthy()

    sponsoredFPCPaymentMethod = await getSponsoredFeePaymentMethod(feeManager.getWallet().pxe)
  }, 60000)

  it(" get the address of the admin account", async () => {
    const accounts = await feeManager.getWallet().getAccounts()
    const adminAccount = accounts[0].item
    expect(adminAccount).toBeDefined()

    //get the account
    const account = feeManager.getDeployerAccount()
    expect(account).toBeDefined()
    expect(account.getAddress()).toBe(adminAccount)
  })

  it("deploys out own sponsored FPC", async () => {
    const ourFPC = await feeManager.deploySponsoredFPC({
      from: feeManager.getDeployerAccount().getAddress(),
      fee: {
        paymentMethod: sponsoredFPCPaymentMethod,
      },
    })
    FPCInstance = ourFPC.instance
    FPCArtifact = ourFPC.artifact
    expect(ourFPC).toBeDefined()

    ourSponsoredFPCAddress = feeManager.getSponsoredFPCAddress()
    expect(ourSponsoredFPCAddress).toEqual(ourFPC.address)
  })

  it(" get some fee juice", async () => {
    // Get initial L2 balance
    const deployerAccount = feeManager.getDeployerAccount()
    const bridgeHandler = feeManager.getBridgeHandler()

    const balanceBefore = await bridgeHandler.getL2Balance(
      ourSponsoredFPCAddress,
      deployerAccount.getAddress(),
    )
    console.log("L2 balance before:", balanceBefore.toString())

    // Bridge fee juice from L1 to L2
    await feeManager.getFeeJuiceAndDeploy(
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
      GasSettings.fallback({
        maxFeesPerGas: (await feeManager.getWallet().node.getCurrentMinFees()).mul(1.5),
      }),
    )
    const tx = await feeManager.topFPCWithFeeJuice(
      FEE_JUICE_AMOUNT,
      ourSponsoredFPCAddress,
      true,
      obsidionFeePaymentMethod,
    )
    console.log("tx: ", tx)
    expect(tx).toBeGreaterThan(0n)
  })

  // Disappointingly, this only works with one pxe running, cannot create multiple pxe instances and test this.
  it(" publishes ObsidionAccount class", async () => {
    contractService = feeManager.getContractService()
    expect(contractService).toBeDefined()

    const deployOption = {
      from: feeManager.getDeployerAccount().getAddress(),
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(
          ourSponsoredFPCAddress,
          GasSettings.fallback({
            maxFeesPerGas: (await feeManager.getWallet().node.getCurrentMinFees()).mul(1.5),
          }),
        ),
      },
    }

    // Deploy an obsidion account class
    const accountArtifact = await feeManager
      .getContractService()
      .getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount)
    const publicClass = await ObsidionAccountContract.deploy(
      feeManager.getWallet(),
      accountArtifact,
    ).send(deployOption)
    expect(publicClass).toBeDefined()

    console.log("account deployed at:", publicClass.contract.address.toString())
  })

  it("should expose service instances via getters", async () => {
    const fpcDeployer = feeManager.getFPCDeployer()
    const bridgeHandler = feeManager.getBridgeHandler()

    expect(fpcDeployer).toBeDefined()
    expect(bridgeHandler).toBeDefined()

    // Verify they're functional
    const l1Balance = await bridgeHandler.getL1Balance()
    expect(l1Balance).toBeDefined()
    console.log("L1 Balance:", l1Balance.toString())
  })

  it("should register and get Aztec's existing Sponsored FPC", async () => {
    const fpcDeployer = feeManager.getFPCDeployer()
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
    const existingPaymentMethod = await feeManager
      .getFPCDeployer()
      .registerAndGetExistingSponsoredFPC()

    const ourFPC = await feeManager.deploySponsoredFPCWithFunding({
      network: Network.SANDBOX,
      existingSponsoredPaymentMethod: existingPaymentMethod,
      feeJuiceAmount: FEE_JUICE_AMOUNT,
    })

    expect(ourFPC).toBeDefined()
    expect(ourFPC.address).toBeDefined()
    expect(ourFPC.paymentType).toBe(FPCPaymentType.SPONSOR_FPC)

    // Verify we can get the address
    const fpcAddress = feeManager.getSponsoredFPCAddress()
    expect(fpcAddress).toEqual(ourFPC.address)

    // Verify balance
    const balance = await feeManager.getFPCBalance(ourFPC.address)

    expect(balance).toBeGreaterThanOrEqual(FEE_JUICE_AMOUNT)
    console.log("Our Sponsored FPC balance:", balance.toString())
  }, 300000)
})
