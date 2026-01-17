import { FeeWallet } from "../../../backend/fees/src/wallet/FeeWallet"
import { it, describe, expect } from "vitest"
import {
  AUTH_TYPE,
  ContractService,
  CONTRACT_SERVICE_VERSION,
  createEcdsaK256AuthenticatorService,
  DEFAULT_CONTRACTS,
  FPCService,
  getSponsoredFPCInstance,
  NodeContractServiceStorage,
  ObsidionAccountContract,
  ObsidionFeeJuicePaymentMethod,
} from "../../src/index.js"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { createAuthenticator } from "../account/utils.js"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { deployToken, setupAdditionalPXE } from "../utils/index.js"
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
  let ecdsaK256ModuleInstance: ContractInstanceWithAddress
  let ecdsaK256ModuleArtifact: ContractArtifact
  let sponsoredFPCAddress: AztecAddress
  let FPCInstance: ContractInstanceWithAddress
  let FPCArtifact: ContractArtifact
  let contractService: any // Using 'any' due to dist/src module type mismatch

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
    const deployerAccount = feeWallet.getDeployerAccount()

    const tx = feeWallet.getFeeJuiceAndDeploy(FEE_JUICE_AMOUNT, true, deployerAccount)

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

    // TODO: should we make this a method on the FeeWallet class?
    const ecdsaK256Service = createEcdsaK256AuthenticatorService(
      feeWallet.getWallet() as any,
      feeWallet.getDeployerAccount(),
      undefined, // address
      undefined, // browserStorage
      contractService as any, // pass FeeWallet's ContractService instance (cast needed due to dist/src module split)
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

  it(" in a new pxe, users can create account and deploy token", async () => {
    // Create a truly separate PXE with its own storage
    const userSetup = await setupAdditionalPXE(feeWallet.getWallet().node)
    const userWallet = userSetup.wallet

    // Create a new ContractService for the user's PXE
    const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"
    const userStorage = new NodeContractServiceStorage(CONTRACT_SERVICE_VERSION, "sandbox")
    const userContractService = ContractService.getInstance(
      userStorage,
      userWallet.node,
      userWallet.pxe,
      "sandbox",
      {
        useHardcodedArtifact: isLocalArtifact,
        useLocalArtifactForToken: isLocalArtifact,
      },
    )

    // Set the already-deployed ecdsaK256Module address in the user's ContractService
    await userContractService.setContractAddress(
      DEFAULT_CONTRACTS.ecdsaK256Module,
      ecdsaK256AuthAddress,
    )

    // Register the ECDSA K256 module contract on user's PXE
    await userWallet.pxe.registerContract({
      instance: ecdsaK256ModuleInstance,
      artifact: ecdsaK256ModuleArtifact,
    })

    // Register FeeWallet's SponsoredFPC on the user's PXE
    // (FPCInstance and FPCArtifact are captured from the previous test)
    await userWallet.pxe.registerContract({
      instance: FPCInstance,
      artifact: FPCArtifact,
    })

    // Set the sponsorFPC address (used for default payment method)
    await userContractService.setContractAddress(DEFAULT_CONTRACTS.sponsorFPC, sponsoredFPCAddress)

    // Initialize FPCService for the user's wallet
    FPCService.getInstance(userWallet, userContractService)

    const ecdsaK256Service = createEcdsaK256AuthenticatorService(
      userWallet,
      undefined, // no deployer, already deployed
      ecdsaK256AuthAddress, // pass the deployed address
      undefined,
      userContractService,
    )
    userWallet.registerAuthenticatorService(AUTH_TYPE.ECDSA_K256, ecdsaK256Service)

    const secretKey = Fr.random()
    const ecdsaAuthWitnessProvider = await createAuthenticator(ecdsaK256Service)
    console.log("secretKey: ", secretKey.toString())

    // Create obsidion account - pass the user's ContractService
    const obsidionAccount = await userWallet.createObsidionAccount(
      secretKey,
      ecdsaAuthWitnessProvider,
      undefined,
      // userContractService,
    )
    expect(obsidionAccount).toBeDefined()

    const options = await userWallet.getDefaultPaymentOptions(obsidionAccount.getAddress())
    console.log("options: ", options)

    const token = await deployToken(
      userWallet,
      obsidionAccount.getAddress(),
      obsidionAccount.getAddress(),
      TOKEN_AMOUNT,
      undefined,
      "Test Token",
      "TT",
      18n,
      options,
    )
    expect(token).toBeDefined()
  })
})
