import { FPCManager } from "../../src/fpc/FPCManager.js"
import { it, describe, expect } from "vitest"
import {
  ObsidionFeeJuicePaymentMethod,
  FPCPaymentType,
  getSponsoredFeePaymentMethod,
  Network,
} from "@obsidion/sdk"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import dotenv from "dotenv"
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
import { getSandboxGasSettings } from "./utils.js"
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

  it(" initialize the fee manager", async () => {
    // Use custom SponsoredFPC address if set (sandbox may differ from deterministic address)
    const sponsoredFpcAddress = process.env.SPONSORED_FPC_ADDRESS || undefined

    feeManager = await FPCManager.create({
      adminSecretKey: TEST_ADMIN_SECRET,
      sponsoredFpcAddress,
      // Isolate PXE LMDB per test file so another file's lifecycle (close,
      // resize, etc.) can't invalidate our env pointer mid-flight.
      dataDirectory: `pxe-test-fee_manager-${Date.now()}`,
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
      await getSandboxGasSettings(feeManager.getWallet().node),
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

  it("invokes sendOptionsFactory separately for deployAndFundClaimFPC's two legs", async () => {
    // A zero-valued but structurally complete config encodes and deploys (nothing
    // dereferences the zero keys at deploy time), so both legs run: the deploy tx and the
    // funding claim must each consult the factory for fresh send options.
    const { makeClaimFpcConfig } = await import("@obsidion/sdk")
    const zeroConfig = makeClaimFpcConfig({
      domain_owner_pub_key_x_hi: Fr.ZERO,
      domain_owner_pub_key_x_lo: Fr.ZERO,
      domain_owner_pub_key_y_hi: Fr.ZERO,
      domain_owner_pub_key_y_lo: Fr.ZERO,
      registry_domain_separator_hi: Fr.ZERO,
      registry_domain_separator_lo: Fr.ZERO,
      factory_address: Fr.ZERO,
      implementation_address: Fr.ZERO,
      max_daily_tx: 1,
      sipa_broadcaster: AztecAddress.ZERO,
      sipa_resolver_pub_key_x_lo: Fr.ZERO,
      sipa_resolver_pub_key_x_hi: Fr.ZERO,
      sipa_resolver_pub_key_y_lo: Fr.ZERO,
      sipa_resolver_pub_key_y_hi: Fr.ZERO,
      sipa_vkey_hash: Fr.ZERO,
      refill_period: 86400n,
      max_fee_per_da_gas: 0n,
      max_fee_per_l2_gas: 0n,
      entries: [],
    })

    let calls = 0
    const factory = async () => {
      calls++
      return {
        from: feeManager.getDeployerAccount().getAddress(),
        fee: {
          paymentMethod: sponsoredFPCPaymentMethod,
          gasSettings: await getSandboxGasSettings(feeManager.getWallet().node, 2),
        },
      }
    }

    await feeManager.deployAndFundClaimFPC(zeroConfig, {
      network: Network.SANDBOX,
      sendOptionsFactory: factory,
      feeJuiceAmount: FEE_JUICE_AMOUNT,
    })

    expect(calls).toBe(2)
  }, 300000)

  it("invokes sendOptionsFactory separately for deployAndFundObsidionFPC's two legs", async () => {
    // ObsidionFPC is deployed after the PasswordFPC payer activates on mainnet, so both of its
    // legs must route through the caller's factory rather than the admin's own fee juice.
    let calls = 0
    const factory = async () => {
      calls++
      return {
        from: feeManager.getDeployerAccount().getAddress(),
        fee: {
          paymentMethod: sponsoredFPCPaymentMethod,
          gasSettings: await getSandboxGasSettings(feeManager.getWallet().node, 2),
        },
      }
    }

    await feeManager.deployAndFundObsidionFPC(Fr.ZERO, Fr.ZERO, {
      network: Network.SANDBOX,
      sendOptionsFactory: factory,
      feeJuiceAmount: FEE_JUICE_AMOUNT,
    })

    expect(calls).toBe(2)
  }, 300000)
})
