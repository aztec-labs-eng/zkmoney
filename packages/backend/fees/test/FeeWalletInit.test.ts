import { FPCManager } from "../src/FPCManager.js"
import { it, describe, expect } from "vitest"
import {
  AUTH_TYPE,
  ContractService,
  CONTRACT_SERVICE_VERSION,
  createEcdsaK256AuthenticatorService,
  DEFAULT_CONTRACTS,
  getSponsoredFPCInstance,
  NodeContractServiceStorage,
  ObsidionAccountContract,
  ObsidionFeeJuicePaymentMethod,
  EcdsaK256AuthenticatorService,
} from "@obsidion/sdk"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxStatus } from "@aztec/stdlib/tx"
import { FPCDeployer } from "../src/FPCDeployer.js"

// Testing the FPCManager class which will be used to deploy infrastructure contracts
// using a Schnorr admin account.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times

// Helper function to create an authenticator for testing
async function createAuthenticator(ecdsaK256Service: EcdsaK256AuthenticatorService) {
  const { EcdsaKAuthenticator } = await import("@obsidion/sdk")
  const ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
    await ecdsaK256Service.getContractAddress(),
    ecdsaSigningKey,
  )
  return ecdsaAuthWitnessProvider
}

describe("Fee Wallet Initialization", () => {
  let feeWallet: FPCManager
  let ecdsaK256AuthAddress: AztecAddress
  let ecdsaK256ModuleInstance: ContractInstanceWithAddress
  let ecdsaK256ModuleArtifact: ContractArtifact
  let sponsoredFPCAddress: AztecAddress
  let FPCInstance: ContractInstanceWithAddress
  let FPCArtifact: ContractArtifact
  let contractService: any // Using 'any' due to dist/src module type mismatch

  it(" initialize the fee wallet", async () => {
    feeWallet = await FPCManager.create()
    expect(feeWallet.isReady()).toBeTruthy()

    // Register SponsoredFPC for block advancement in tests
    const sponsoredFPCInstance = await getSponsoredFPCInstance()
    await feeWallet.getWallet().pxe.registerContract({
      instance: sponsoredFPCInstance,
      artifact: SponsoredFPCContractArtifact,
    })
  })

  it(" get the address of the admin account", async () => {
    const accounts = await feeWallet.getWallet().getAccounts()
    const adminAccount = accounts[0].item
    expect(adminAccount).toBeDefined()

    //get the account
    const account = feeWallet.getDeployerAccount()
    expect(account).toBeDefined()
    expect(account.getAddress()).toBe(adminAccount)
  })

  it(" get some fee juice", async () => {
    // Register the test account with FPCManager's wallet instance
    const deployerAccount = feeWallet.getDeployerAccount()

    const tx = feeWallet.getFeeJuiceAndDeploy(FEE_JUICE_AMOUNT, true)

    const result = await tx
    expect(result).toBeDefined()
  })

  it("deploys out own sponsored FPC", async () => {
    const tx = await feeWallet.deploySponsoredFPC()
    FPCInstance = tx.instance
    FPCArtifact = tx.artifact
    expect(tx).toBeDefined()

    sponsoredFPCAddress = await feeWallet.getSponsoredFPCAddress()
    expect(sponsoredFPCAddress).toEqual(tx.address)
  })

  it("tops the sponsor FPC with fee juice", async () => {
    const tx = await feeWallet.topSponsoredFPCWithFeeJuice(FEE_JUICE_AMOUNT, true)
    console.log("tx: ", tx)
    expect(tx).toBeGreaterThan(0n)
  })

  // Disappointingly, this only works with one pxe running, cannot create multiple pxe instances and test this.
  it(" deploys the authenticator contract and publishes ObsidionAccount class", async () => {
    contractService = feeWallet.getContractService()
    expect(contractService).toBeDefined()

    // TODO: should we make this a method on the FPCManager class?
    const ecdsaK256Service = createEcdsaK256AuthenticatorService(
      feeWallet.getWallet() as any,
      feeWallet.getDeployerAccount(),
    )
    const deployOption = {
      from: feeWallet.getDeployerAccount().getAddress(),
      fee: {
        paymentMethod: new ObsidionFeeJuicePaymentMethod(
          sponsoredFPCAddress,
          GasSettings.default({
            maxFeesPerGas: (await feeWallet.getWallet().node.getCurrentBaseFees()).mul(1.5),
          }),
        ),
      },
    }
    const ecdsaAuthenticatorContract = await ecdsaK256Service.deployModule(deployOption)
    expect(ecdsaAuthenticatorContract).toBeDefined()
    ecdsaK256AuthAddress = ecdsaAuthenticatorContract!.address

    // Capture the ECDSA module instance and artifact for registration on other PXEs
    ecdsaK256ModuleInstance = (await feeWallet
      .getWallet()
      .pxe.getContractInstance(ecdsaK256AuthAddress))!
    ecdsaK256ModuleArtifact = await feeWallet
      .getContractService()
      .getArtifactForContract(DEFAULT_CONTRACTS.ecdsaK256Module)

    //set the address in the contract service
    await contractService.setContractAddress(
      DEFAULT_CONTRACTS.ecdsaK256Module,
      ecdsaK256AuthAddress,
    )

    //deploy an obsidion account class
    const accountArtifact = await feeWallet
      .getContractService()
      .getArtifactForContract(DEFAULT_CONTRACTS.obsidionAccount)
    const publicClass = await ObsidionAccountContract.deploy(feeWallet.getWallet(), accountArtifact)
      .send({
        from: feeWallet.getDeployerAccount().getAddress(),
        fee: {
          paymentMethod: new ObsidionFeeJuicePaymentMethod(
            sponsoredFPCAddress,
            GasSettings.default({
              maxFeesPerGas: (await feeWallet.getWallet().node.getCurrentBaseFees()).mul(1.5),
            }),
          ),
        },
      })
      .wait()
    expect(publicClass.status).toBe(TxStatus.SUCCESS)

    const ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
    const ecdsaSigningKey = ecdsaAuthWitnessProvider.getAuthKey()

    console.log("ecdsaSigningKey: ", ecdsaSigningKey)
    expect(ecdsaSigningKey).toBeDefined()
  })
})
