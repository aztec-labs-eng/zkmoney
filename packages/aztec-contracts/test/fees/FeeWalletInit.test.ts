import { FeeWallet } from "../../src/fee/FeeWallet.js"
import { it, describe, expect } from "vitest"
import { getSponsoredFPCInstance } from "../../src/index.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"

// Testing the FeeWallet class which will be used to deploy the Obsidion Deployer FPC and other
// FPC contracts for uers.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times

describe("Fee Wallet Initialization", () => {
  let feeWallet: FeeWallet

  it(" initialize the fee wallet", async () => {
    feeWallet = FeeWallet.getInstance()
    await feeWallet.initialize()
    expect(feeWallet.isReady()).toBeTruthy()

    // Register SponsoredFPC for block advancement in tests
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await feeWallet.getWallet().pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
  })

  it(" get the address of the obsidion deployer fpc", async () => {
    const accounts = await feeWallet.getWallet().getAccounts()
    const obsidionDeployerFPC = accounts[0].item
    expect(obsidionDeployerFPC).toBeDefined()

    //get the account
    const account = feeWallet.getDeployerAccount()
    expect(account).toBeDefined()
    expect(account.getAddress()).toBe(obsidionDeployerFPC)
  })

  it(" get some fee juice", async () => {
    // Register the test account with FeeWallet's wallet instance
    const deployerAccount = await feeWallet.getDeployerAccount()

    const tx = feeWallet.getFeeJuiceAndDeploy(FEE_JUICE_AMOUNT, true, deployerAccount)

    const result = await tx
    console.log("tx result: ", result)
    expect(result).toBeDefined()
  })

  it("deploys out own sponsored FPC", async () => {
    const tx = await feeWallet.deploySponsoredFPC()
    expect(tx).toBeDefined()

    const sponsoredFPCAddress = await feeWallet.getSponsoredFPCAddress()
    expect(sponsoredFPCAddress).toEqual(tx.address)
  })

  it("tops the sponsor FPC with fee juice", async () => {
    const tx = await feeWallet.topSponsoredFPCWithFeeJuice(FEE_JUICE_AMOUNT, true)
    console.log("tx: ", tx)
    expect(tx).toBeGreaterThan(0n)
  })
})
