//This is a test with a modified kernal account to have the option to add the email during creation of the account.

import { beforeAll, it, describe, expect, beforeEach } from "vitest"
import {
  EcdsaK256ModuleContract,
  EmailRegistryContract,
  KernelAccountContract,
  KernelAccountContractArtifact,
} from "../../src/artifacts/index.js"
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
import { SANDBOX_URL } from "../constants.js"
import { createAccount, getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import {
  bytesToFields,
  emailToFixedByteArray,
  prepareJwtFromGoogle,
  registerEmail,
} from "../../src/email/emailRegistrytest.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistrytest.js"
import { createEmailRegistryDeployer, EmailRegistryDeployer } from "../../src/email/emailHelpers.js"
import dotenv from "dotenv"
import { sendEmptyTxs } from "../../src/kernel/utils/helper.js"
import { poseidon2Hash } from "@zkpassport/poseidon2"
import { EcdsaKEmailAuthenticator } from "../../src/kernel/authenticators/email/EcdsaKEmailAuthenticator.js"
import { KernelAccountWalletWithKey } from "../../src/kernel/KernelAccountWalletWithKey.js"
import { KernelEmailContractClass } from "../../src/kernel/authenticators/email/KernelEmailContractClass.js"
import { KernelAccountWithEmail } from "../../src/kernel/authenticators/email/KernelAccounttWithEmail.js"
import {
  KernelAccountWithEmailContract,
  KernelAccountWithEmailContractArtifact,
} from "../../src/artifacts/KernelAccountWithEmail.js"
import { GasSettings } from "@aztec/circuits.js"
import { HOSTED_SERVICE_URL } from "../../src/email/utilstest.js"
import { EmailAuthenticatorInterface } from "../../src/kernel/authenticators/email/interfaces.js"
dotenv.config()

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let ecdsaAuthWitnessProvider: EmailAuthenticatorInterface
  let kernelAccount: KernelAccountWalletWithKey
  let kernelAccountContract: KernelAccountContract
  let jwt: string
  let jwt2: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryDeployer: EmailRegistryDeployer
  let emailRegistry: EmailRegistryContract
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let ecdsaSigningKey: Buffer
  let secretKey: Fr
  let accountManager: AccountManager
  const SALT = Fr.random()
  let registryDeployer: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let deployer: AccountWalletWithSecretKey
  let deployedAccount: AccountWalletWithSecretKey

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
    processedJwt2 = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)

    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    // await advanceBlockBy2(pxe)
    await sendEmptyTxs(registryDeployer!, 4)
  })

  it("should deploy the account and register the email in one transaction", async () => {
    deployer = (await getDeployedTestAccountsWallets(pxe))[0]
    console.log("deployer address: ", deployer.getAddress())

    // deploy Validators
    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKEmailAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
      true,
      emailRegistryAddress,
      processedJwt,
    )

    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    //need to make the kernel account and batch with the email registry
    const SALT = Fr.random()

    const kernelAccountWithEmailContractClass = new KernelEmailContractClass(
      ecdsaAuthWitnessProvider,
      true,
      emailRegistryAddress,
      processedJwt,
    )

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountWithEmailContractClass,
      SALT,
    )

    const kernelAccountWithEmail = new KernelAccountWalletWithKey(
      pxe,
      new KernelAccountWithEmail(
        ecdsaAuthWitnessProvider,
        await accountManager.getCompleteAddress(),
        true,
        emailRegistryAddress,
        processedJwt,
        await pxe.getNodeInfo(),
      ),
      secretKey,
      SALT,
    )

    deployedAddress = await (await accountManager.getCompleteAddress()).address
    deployedAccount = await accountManager.getWallet()

    console.log(
      "KernelAccountWalletWithKey instanciated: ",
      kernelAccountWithEmail.getAddress().toString(),
    )

    await accountManager.register()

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
      const args = await ecdsaAuthWitnessProvider.getDeploymentArgs()
      if (!args) throw new Error("Failed to get deployment args")

      console.log("Deployment args in test:", args)

      // Following the same pattern as createKernelAccountWallet
      const deployTx = await KernelAccountWithEmailContract.deployWithPublicKeys(
        accountManager.getInstance().publicKeys,
        deployer,
        args[0] as AztecAddress, // authenticator_address
        args[1] as Fr[], // signing_pubkeys
        true, // addingEmail
        emailRegistryAddress,
        processedJwt,
      )
        .send({
          ...options,
          contractAddressSalt: SALT,
          universalDeploy: true,
        })
        .wait()

      console.log("deployTx: ", deployTx.txHash.toString())

      // just to make sure shared mutable state is updated for testing in local sandbox
      await sendEmptyTxs(deployer, 5)

      expect(deployTx.txHash).toBeDefined()
    } catch (error) {
      console.error("Deploy failed with error:", error)
      if (error.response) {
        console.error("Response details:", error.response)
      }
      throw error
    }
  })

  it("checks the email in the registry is linked to the correct address", async () => {
    // Get the email bytes from the processed JWT
    const emailBytes = processedJwt.email_bytes

    // Convert email bytes to fields for hashing
    const emailFields = bytesToFields(emailBytes)

    // Hash the email fields using Poseidon
    const emailHashFr = poseidon2Hash(emailFields)

    // Convert the hash to Fr type for contract call
    const emailHash = Fr.fromString(emailHashFr.toString())

    // Get the associated address from the registry
    const associatedAddress = await emailRegistry
      .withWallet(deployer)
      .methods.get_associated_address(emailHash)
      .simulate()
    console.log("Associated address: ", associatedAddress.toString())

    // Get the kernel account's address that we just deployed
    const expectedAddress = await deployedAddress.toString()

    //make sure it is not the deployer address
    expect(associatedAddress.toString()).not.toBe(deployer.getAddress().toString())
    // Check that they match
    expect(associatedAddress.toString()).to.equal(expectedAddress.toString())
  })

  it("changes the email", async () => {
    const emailBytes = processedJwt.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const emailHash = await poseidon2Hash(emailFields)

    const intentAction = {
      caller: deployedAddress,
      action: emailRegistry.methods.change_email(emailHash, processedJwt2),
    }

    await deployedAccount.createAuthWit(intentAction)

    await sendEmptyTxs(deployedAccount, 1)

    const update = await emailRegistry!
      .withWallet(deployedAccount)
      .methods.change_email(emailHash, processedJwt2)
      .send()
      .wait()
    expect(update).toBeDefined()

    await sendEmptyTxs(deployedAccount, 1)

    //check the new email is registered
    //new emailhash
    const new_emailbytes = processedJwt2.email_bytes
    const new_emailFields = bytesToFields(new_emailbytes)
    const new_emailHash = await poseidon2Hash(new_emailFields)

    const newAddress = await emailRegistry!
      .withWallet(deployedAccount)
      .methods.get_associated_address(new_emailHash)
      .simulate()
    console.log("New Address: ", newAddress.toString())
    expect(newAddress.toString()).toBe(deployedAddress.toString())

    console.log("Deployed Account Address:", deployedAccount.getAddress().toString())
    console.log("Email Registry Address:", emailRegistry.address.toString())
    console.log("Auth Witness Provider Address:", ecdsaAuthenticatorContract.address.toString())
  })

  it("removes the email", async () => {
    const emailBytes = processedJwt2.email_bytes
    const emailFields = bytesToFields(emailBytes)
    const emailHash2 = await poseidon2Hash(emailFields)

    // Create intent action for removal
    const intentAction = {
      caller: deployedAddress,
      action: emailRegistry.methods.remove_email(emailHash2),
    }

    // Create auth witness for removal
    await deployedAccount.createAuthWit(intentAction)

    await sendEmptyTxs(deployedAccount, 1)

    const remove = await emailRegistry!
      .withWallet(deployedAccount)
      .methods.remove_email(emailHash2)
      .send()
      .wait()
    expect(remove).toBeDefined()

    await sendEmptyTxs(deployedAccount, 1)

    //check the address
    await expect(
      emailRegistry!
        .withWallet(deployedAccount)
        .methods.get_associated_address(emailHash2)
        .simulate(),
    ).rejects.toThrow()
  })
})
