import { FeeWallet } from "../../src/fee/FeeWallet.js"
import { it, describe, expect } from "vitest"
import {
  createEcdsaK256AuthenticatorService,
  DEFAULT_CONTRACTS,
  getSponsoredFPCInstance,
  ObsidionAccountContract,
  ObsidionFeeJuicePaymentMethod,
  TokenContract,
} from "../../src/index.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { createAuthenticator } from "../account/utils.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { deployToken } from "../utils/index.js"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { ContractArtifact } from "@aztec/aztec.js/abi"
import { GasSettings } from "@aztec/stdlib/gas"
import { TxStatus } from "@aztec/stdlib/tx"

// Testing the FeeWallet class which will be used to deploy the Obsidion Deployer FPC and other
// FPC contracts for uers.

const FEE_JUICE_AMOUNT = 1000000000000000000000n // 1000x less than the amount the wallet has, so we can run the tests multiple times
const TOKEN_AMOUNT = 1000000000000000000000000n

describe("Fee Wallet Initialization", () => {
  let feeWallet: FeeWallet
  let ecdsaK256AuthAddress: AztecAddress
  let sponsoredFPCAddress: AztecAddress
  let FPCInstance: ContractInstanceWithAddress
  let FPCArtifact: ContractArtifact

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
    // TODO: should we make this a method on the FeeWallet class?
    const ecdsaK256Service = createEcdsaK256AuthenticatorService(
      feeWallet.getWallet(),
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

    const secretKey = Fr.random()
    const obsidionAccount = await feeWallet
      .getWallet()
      .createObsidionAccount(secretKey, ecdsaAuthWitnessProvider)

    const contractMetadata = await feeWallet
      .getWallet()
      .pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after creation: ", contractMetadata)
    expect(contractMetadata.isContractPublished).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(false)

    //register the obsidion account in fee wallet pxe as sender
    await feeWallet.getWallet().pxe.registerSender(obsidionAccount.getAddress())

    const paymentMethod = await feeWallet
      .getWallet()
      .getDefaultPaymentOptions(feeWallet.getDeployerAccount().getAddress())

    //deploy the token with fee wallet
    const token = await deployToken(
      feeWallet.getWallet(),
      feeWallet.getDeployerAccount().getAddress(),
      feeWallet.getDeployerAccount().getAddress(),
      TOKEN_AMOUNT,
      undefined,
      "Test Token",
      "TT",
      18n,
      paymentMethod,
    )
    expect(token).toBeDefined()
    const tokenContract = token.contract as TokenContract

    //send tokens to the obsidion account
    const sendTx = await tokenContract
      .withWallet(feeWallet.getWallet())
      .methods.transfer_private_to_private(
        feeWallet.getDeployerAccount().getAddress(),
        obsidionAccount.getAddress(),
        TOKEN_AMOUNT,
        0,
      )
      .send(paymentMethod)
      .wait()
    console.log("sendTx: ", sendTx)
    expect(sendTx.status).toBe(TxStatus.SUCCESS)

    const balanceBefore = await tokenContract
      .withWallet(feeWallet.getWallet())
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceBefore: ", balanceBefore)

    // obsidionwallet payment method
    const paymentOptions = await feeWallet
      .getWallet()
      .getDefaultPaymentOptions(obsidionAccount.getAddress())

    //send tokens to the obsidion account
    const sendTx2 = await tokenContract
      .withWallet(feeWallet.getWallet())
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        feeWallet.getDeployerAccount().getAddress(),
        1000n,
        0,
      )
      .send(paymentOptions)
      .wait()
    console.log("sendTx2: ", sendTx2)
    expect(sendTx2.status).toBe(TxStatus.SUCCESS)
  })
})
