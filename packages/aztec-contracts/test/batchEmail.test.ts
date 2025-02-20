//test to follow the flow of creating the first account in the pxe, not deploying it yet
//and batching the call with adding the email address
import { beforeAll, it, describe, expect, beforeEach } from "vitest"
import {
  EcdsaK256ModuleContract,
  EmailRegistryContract,
  KernelAccountContract,
  KernelAccountContractArtifact,
} from "../src/artifacts/index.js"
import {
  AccountManager,
  AccountWalletWithSecretKey,
  AztecAddress,
  BatchCall,
  createPXEClient,
  Fr,
  NoFeePaymentMethod,
  PXE,
  SendMethodOptions,
  DeployOptions,
  FunctionCall,
  DeployMethod,
} from "@aztec/aztec.js"
// import { DeployAccountMethod } from "@aztec/aztec.js/account_manager/deploy_account_method"
import { SANDBOX_URL } from "./constants.js"
import { createAccount, getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
} from "../src/email/emailRegistrytest.js"
import { PublicKeyRegistry } from "../src/email/PublicKeyRegistrytest.js"
import { createEmailRegistryDeployer, EmailRegistryDeployer } from "../src/email/emailHelpers.js"
import dotenv from "dotenv"
import { sendEmptyTxs } from "../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EcdsaKAuthenticator } from "../src/kernel/authenticators/EcdsaKAuthenticator.js"
import { KernelAccountWalletWithKey } from "../src/kernel/KernelAccountWalletWithKey.js"
import {
  KernelAccount,
  KernelAccountContractClass,
  KernelAuthenticatorInterface,
} from "../src/kernel/index.js"
import { GasSettings } from "@aztec/circuits.js"
import { HOSTED_SERVICE_URL } from "../src/email/utilstest.js"
dotenv.config()

describe("Batch Email Registration", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
  let kernelAccount: KernelAccountWalletWithKey
  let kernelAccountContract: KernelAccountContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryDeployer: EmailRegistryDeployer
  let emailRegistry: EmailRegistryContract
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let ecdsaSigningKey: Buffer
  let secretKey: Fr
  const SALT = Fr.random()
  let registryDeployer: AccountWalletWithSecretKey

  beforeAll(async () => {
    pxe = createPXEClient(SANDBOX_URL)
    registryDeployer = await createAccount(pxe)
    user = await createAccount(pxe)
    //For this test you will have to put in your own JWT.
    jwt = process.env.JWT!
    jwt2 = process.env.JWT2!

    // Move contract deployment and setup here
    publicKeyRegistry = new PublicKeyRegistry(HOSTED_SERVICE_URL)
    emailRegistryDeployer = await createEmailRegistryDeployer(pxe)
    ;({ emailRegistry, emailRegistryAddress } = await emailRegistryDeployer.deployAndInitialize())
    processedJwt = await prepareJwtFromGoogle(jwt, publicKeyRegistry)

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await advanceBlockBy2(pxe)
    await sendEmptyTxs(registryDeployer!, 4)
  })

  it("should batch the call deploy account and register email", async () => {
    let deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("deployer address: ", deployer.getAddress())

    // deploy Validators
    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract

    console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    //need to make the kernel account and batch with the email registry
    const SALT = Fr.random()

    const kernelAccountContractClass = new KernelAccountContractClass(ecdsaAuthWitnessProvider)
    console.log("Creating kernel account with params:", {
      secretKey: secretKey.toString(),
      authWitnessProvider: {
        type: ecdsaAuthWitnessProvider.constructor.name,
      },
      salt: SALT?.toString(),
    })

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountContractClass,
      SALT,
    )

    // Instanciate KernelAccountWalletWithKey
    const kernelAccount = new KernelAccountWalletWithKey(
      pxe,
      new KernelAccount(
        ecdsaAuthWitnessProvider,
        await accountManager.getCompleteAddress(),
        await pxe.getNodeInfo(),
      ),
      secretKey,
      SALT,
    )
    console.log("KernelAccountWalletWithKey instanciated: ", kernelAccount.getAddress().toString())

    let options: SendMethodOptions | undefined = undefined
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const paymentMethod = new NoFeePaymentMethod()
    options = {
      fee: { gasSettings, paymentMethod },
    }

    try {
      const args = (await ecdsaAuthWitnessProvider.getDeploymentArgs()) ?? []

      // First register the account with account manager to ensure proper setup
      await accountManager.register()

      // Get the deployment request
      const deployRequest = await KernelAccountContract.deployWithPublicKeys(
        accountManager.getInstance().publicKeys,
        deployer,
        args[0],
        args[1],
      ).request({
        contractAddressSalt: SALT,
        universalDeploy: true,
      } as DeployOptions)

      // Get the email registration call using the deployer
      const emailRequest = await emailRegistry
        .withWallet(deployer)
        .methods.add_email(processedJwt)
        .request()

      // Create and send the batch transaction using the deployer
      const batch = new BatchCall(deployer, [...deployRequest.calls, emailRequest])
      const receipt = await batch.send(options).wait()

      console.log("Batch transaction completed with receipt:", receipt)

      // Verify the account was deployed and email was registered
      const deployedAddress = await accountManager.getCompleteAddress()
      console.log("Deployed account address:", deployedAddress.toString())
    } catch (error) {
      console.error("Failed to execute batch transaction:", error)
      throw error
    }
  })
})
