//This is a test with a modified kernal account to have the option to add the email during creation of the account.

import { beforeAll, it, describe, expect, beforeEach, afterAll } from "vitest"
import { EcdsaK256ModuleContract, EmailRegistryContract } from "../../src/artifacts/index.js"
import {
  AccountManager,
  AccountWalletWithSecretKey,
  AztecAddress,
  BatchCall,
  createPXEClient,
  Fr,
  PXE,
  SendMethodOptions,
  DeployOptions,
  FunctionCall,
  DeployMethod,
  computeAuthWitMessageHash,
  SentTx,
  AuthWitness,
} from "@aztec/aztec.js"
// import { DeployAccountMethod } from "@aztec/aztec.js/account_manager/deploy_account_method"
import { SANDBOX_URL } from "../constants.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import dotenv from "dotenv"
import { EmailParams, sendEmptyTxs } from "../../src/kernel/utils/helper.js"   
import { poseidon2Hash } from "@zkpassport/poseidon2"
import {
  KernelAccountWithEmailContract,
  KernelAccountWithEmailContractArtifact,
} from "../../src/artifacts/KernelAccountWithEmail.js"
import { PublicKeyRegistry } from "../../src/email/PublicKeyRegistry.js"
import { EmailRegistryService } from "../../src/email/EmailRegistryService.js"
import { bytesToFields } from "../../src/email/index.js"
import { restoreFetch } from "../utils/customizableFetchInterceptor.js"
import { prepareJwtFromGoogle } from "../../src/email/utils.js"
import { loadKeyPairs } from "../utils/jwt.js"
import { generateJwks } from "../utils/jwt.js"
import { generateJwt } from "../utils/jwt.js"
import  path  from "path"
import { setupFetchInterceptor } from "../utils/customizableFetchInterceptor.js"
import { GasSettings } from "@aztec/stdlib/gas"
import { getSponsoredFeePaymentMethod, SponsoredFeePaymentMethod } from "../../src/fee/sponsored_feepament_method.js"
import {
  KernelAccountWalletWithKey as StandardKernelAccountWalletWithKey,
  createKernelAccountWallet,
  EcdsaKAuthenticator,
  KernelAccountContractClass,
  KernelAccount
} from "../../src/kernel/index.js"

dotenv.config()

describe("deploy email in account constructor", () => {
  let pxe: PXE
  let emailRegistryContract: EmailRegistryContract
  let user: AccountWalletWithSecretKey
  let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
  let jwt: string
  let jwt2: string
  let jwt3: string
  let publicKeyRegistry: PublicKeyRegistry
  let emailRegistryService: EmailRegistryService
  let emailRegistryAddress: AztecAddress
  let processedJwt: any
  let processedJwt2: any
  let processedJwt3: any
  let preEmailHash1: bigint
  let preEmailHash2: bigint
  let preEmailHash3: bigint
  let subHash: bigint
  let subHash2: bigint
  let subHash3: bigint
  let calculatedSubHash: string
  let subHashBigInt: bigint
  let calculatedSubHash2: string
  let subHashBigInt2: bigint
  let calculatedSubHash3: string
  let subHashBigInt3: bigint
  let zeroJWT: any
  let ecdsaSigningKey: Buffer
  let secretKey: Fr
  let accountManager: AccountManager
  const SALT = Fr.random()
  let registryDeployer: AccountWalletWithSecretKey
  let deployedAddress: AztecAddress
  let deployer: AccountWalletWithSecretKey
  let deployedAccount: AccountWalletWithSecretKey
  let preEmailHash: bigint
  let wallets: AccountWalletWithSecretKey[]
  let paymentMethod: SponsoredFeePaymentMethod
  let emailHash1: bigint
  let options: SendMethodOptions | undefined = undefined
  let emailParams: EmailParams

  const GOOGLE_CLIENT_ID =
  process.env.GOOGLE_CLIENT_ID || "obsidion-wallet.apps.googleusercontent.com"
const BACKEND_URL = process.env.BACKEND_URL || "http://localhost:5010/email"

  beforeAll(async () => {
    // JWT to sign
    const now = Math.floor(Date.now() / 1000)
    const jwtPayload1 = {
      iat: now,
      exp: now + 86400,
      azp: "123456789-abc123.apps.googleusercontent.com",
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
      iss: "https://accounts.google.com",
      email_verified: true,
      sub: "123456789",
      aud: GOOGLE_CLIENT_ID,
      email: "johnny@obsidion.xyz",
      name: "Johnny Silverhand",
      family_name: "Silverhand",
      given_name: "Johnny",
      nonce: "42",
    }
    const jwtPayload2 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
      name: "Goober",
      family_name: "Goober",
      given_name: "Goober",
      sub: "123457890",
      aud: GOOGLE_CLIENT_ID,
      iat: now - 1000000,
      exp: now + 86400,
      iss: "https://accounts.googles.com",
      email_verified: true,
      picture: "https://obsidion.xyz/obsidion-logo.png",
      jti: "abcdef123456789abcdef123456789abcdef1234",
    }
    const jwtPayload3 = {
      ...jwtPayload1,
      nonce: "69",
      email: "goober@gmail.com",
    }

    // Load keypairs and JWKS
    const keyFilePath = path.join(__dirname, "../fixtures/jwks.json")
    const keyPairs = loadKeyPairs(keyFilePath)
    const jwks = generateJwks(keyPairs)
    // Use the first key pair for signing
    const signingKeyPair = keyPairs[0]
    // Generate JWT tokens
    jwt = generateJwt(jwtPayload1, signingKeyPair)
    jwt2 = generateJwt(jwtPayload2, signingKeyPair)
    jwt3 = generateJwt(jwtPayload3, signingKeyPair)

    // Set up the fetch interceptor to intercept the google certs request
    setupFetchInterceptor({
      shouldIntercept: (url) => url === "https://www.googleapis.com/oauth2/v3/certs",
      mockResponse: jwks,
      statusCode: 200,
    })

    pxe = createPXEClient(SANDBOX_URL)
    // registryDeployer = await createAccount(pxe)
    // user = await createAccount(pxe)
    wallets = await getDeployedTestAccountsWallets(pxe)
    registryDeployer = wallets[0]
    console.log("registryDeployer", registryDeployer.getCompleteAddress().address)
    user = wallets[1]
    console.log("user", user)

    // jwt = process.env.JWT!
    // jwt2 = process.env.JWT2!
    // console.log("jwt", jwt)
    // console.log("jwt2", jwt2)

    const networkID = poseidon2Hash([BigInt(await pxe.getBlockNumber())])

    // Initialize EmailRegistryService for contract deployment and Google key management
    emailRegistryService = new EmailRegistryService(
      registryDeployer,
      BACKEND_URL,
      GOOGLE_CLIENT_ID,
      networkID.toString(),
    )
    // await emailRegistryService.initialize()
    // emailRegistryContract = await emailRegistryService.getOrDeployContract()
    // emailRegistryAddress = emailRegistryContract.address
    emailRegistryContract = await emailRegistryService.deployEmailRegistryAndInitialize()
    emailRegistryAddress = emailRegistryContract.address
    // Update Google public keys using the service
    // await emailRegistryService.updateContractJWK_ID(emailRegistryContract)
    await emailRegistryService.addAudToContract()

    // Setup for JWT processing
    publicKeyRegistry = new PublicKeyRegistry()
    const processedJwt1 = await prepareJwtFromGoogle(jwt, publicKeyRegistry)
    const processedJwt2Result = await prepareJwtFromGoogle(jwt2, publicKeyRegistry)
    const processedJwt3Result = await prepareJwtFromGoogle(jwt3, publicKeyRegistry)
    processedJwt = processedJwt1.input
    processedJwt2 = processedJwt2Result.input
    processedJwt3 = processedJwt3Result.input
    preEmailHash1 = processedJwt1.emailHash
    preEmailHash2 = processedJwt2Result.emailHash
    preEmailHash3 = processedJwt3Result.emailHash
    subHash = processedJwt1.subHash
    subHash2 = processedJwt2Result.subHash
    subHash3 = processedJwt3Result.subHash
    const block1 = await pxe.getBlockNumber()
    console.log("block1", block1)

    await sendEmptyTxs(registryDeployer!, pxe, 4)

    deployedAccount = wallets[2]
    deployedAddress = deployedAccount.getAddress()

    calculatedSubHash = subHash.toString()
    subHashBigInt = BigInt(subHash)
    calculatedSubHash2 = subHash2.toString()
    subHashBigInt2 = BigInt(subHash2)
    calculatedSubHash3 = subHash3.toString()
    subHashBigInt3 = BigInt(subHash3)
  })

  // Restore the original fetch after all tests
  afterAll(() => {
    restoreFetch()
  })

  it("should deploy the account without email", async () => {
    deployer = (await getDeployedTestAccountsWallets(pxe))[0]

    ecdsaAuthenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    secretKey = Fr.random()
    const SALT = Fr.random()

    const kernelAccountWithEmailContractClass = new KernelAccountContractClass(
      ecdsaAuthWitnessProvider,
      undefined,
    )

    const accountManager = await AccountManager.create(
      pxe,
      secretKey,
      kernelAccountWithEmailContractClass,
      SALT,
    )

    const completeAddress = await accountManager.getCompleteAddress()
    console.log("Complete Address:", {
      address: completeAddress.address.toString(),
      partialAddress: completeAddress.partialAddress.toString(),
    })

    const kernelAccountWithEmail = new KernelAccount(
      ecdsaAuthWitnessProvider,
      await accountManager.getCompleteAddress(),
      await pxe.getNodeInfo(),
    )
    console.log("Kernel Account Wallet created at:", kernelAccountWithEmail.getAddress().toString())

    const deployedAddress2 = await (await accountManager.getCompleteAddress()).address
    const deployedAccount2 = await accountManager.getWallet()
    console.log("Deployed Address:", deployedAddress2.toString())

    expect(deployedAccount2).toBeDefined()
    expect(deployedAddress2).toBeDefined()

    await accountManager.register()

    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    options = {
      fee: { gasSettings, paymentMethod },
    }

    const argsResult = await ecdsaAuthWitnessProvider.getDeploymentFunctionAndArgs()
    if (!argsResult) throw new Error("Failed to get deployment args")

    const deployMethod = new DeployMethod(
      accountManager.getInstance().publicKeys,
      deployer,
      KernelAccountWithEmailContractArtifact,
      KernelAccountWithEmailContract.at,
      argsResult.constructorArgs,
      argsResult.constructorName
    )

    const deployTx = await deployMethod
      .send({
        ...options,
        contractAddressSalt: SALT,
        universalDeploy: true,
      })
      .wait()

    console.log("Deploy transaction successful!")

    expect(deployTx).toBeDefined()
    console.log("=== Account Deployment Without Email Completed ===\n")
  })

  it("should deploy the account and register the email in one transaction", async () => {
    let deployer = (await getDeployedTestAccountsWallets(pxe))[0]

    // Deploy authenticator
    let ecdsaAuthenticatorContract2 = (await EcdsaK256ModuleContract.deploy(deployer).send().wait())
      .contract

    emailParams = {
      emailRegistryAddr: emailRegistryAddress,
      processedJwt: processedJwt,
    }

    // Create authenticator witness provider with email
    let ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    let ecdsaAuthWitnessProviderEmail = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract2.address,
      ecdsaSigningKey,
      emailParams,
    )

    // Create account contract class with email
    let secretKey2 = Fr.random()
    const SALT2 = Fr.random()
    const kernelAccountWithEmailContractClass2 = new KernelAccountContractClass(
      ecdsaAuthWitnessProviderEmail,
      emailParams,
    )

    // Create account manager
    const accountManager2 = await AccountManager.create(
      pxe,
      secretKey2,
      kernelAccountWithEmailContractClass2,
      SALT2,
    )

    // Get address information
    const completeAddress2 = await accountManager2.getCompleteAddress()

    // Register account with PXE
    await pxe.registerAccount(secretKey2, completeAddress2.partialAddress)
    await pxe.registerContract({ 
      instance: await accountManager2.getInstance(),
      artifact: KernelAccountWithEmailContractArtifact,
    })


    // Setup fee payment
    const fees = await pxe.getCurrentBaseFees()
    const gasSettings = GasSettings.default({
      maxFeesPerGas: fees,
    })
    const options = {
      fee: { gasSettings, paymentMethod },
    }

    // Deploy the account
    console.log("\n=== Deploying Account with Email ===")
    
    // Get the constructor arguments with email
    const deployArgsResult = await ecdsaAuthWitnessProviderEmail.getDeploymentFunctionAndArgs();
    
    // Create the deployment method manually
    const deployMethod = new DeployMethod(
      accountManager2.getInstance().publicKeys,
      deployer,
      KernelAccountWithEmailContractArtifact,
      KernelAccountWithEmailContract.at,
      deployArgsResult.constructorArgs,
      deployArgsResult.constructorName
    );
    
    // Execute the deployment
    const deployTx = await deployMethod
      .send({
        ...options,
        contractAddressSalt: SALT2,
        universalDeploy: true,
      })
      .wait();
    
    console.log("Deployment successful:", deployTx.txHash.toString());
    
    // Save deployed address for later tests
    deployedAddress = completeAddress2.address;
    deployedAccount = await accountManager2.getWallet();
    
    console.log("Deployed account address:", deployedAddress.toString());
    expect(deployedAddress).toBeDefined();
    expect(deployedAccount).toBeDefined();
      
  })

  it("checks the email in the registry is linked to the correct address", async () => {
    // Before checking email in registry
    if (!deployedAddress) {
      throw new Error("Account not deployed successfully in previous test")
    }

    // Get the email bytes from the processed JWT
    const emailBytes = processedJwt.email_bytes
    // Convert email bytes to fields for hashing
    const emailFields = bytesToFields(emailBytes)

    // Hash the email fields using Poseidon
    const preEmailHash = await poseidon2Hash(emailFields)

    // Get the subHash from the backend

    // Calculate final email hash using retrieved subHash
    emailHash1 = await poseidon2Hash([BigInt(subHash), preEmailHash])

    // Get the associated address from the registry
    const registryWallet = await getDeployedTestAccountsWallets(pxe)
    const registryContract = await EmailRegistryContract.at(emailRegistryAddress, registryWallet[0])

    const associatedAddress = await registryContract.methods
      .get_associated_address(emailHash1)
      .simulate()

    // Get the kernel account's address that we just deployed
    const expectedAddress = await deployedAddress.toString()

    //make sure it is not the deployer address
    expect(associatedAddress.toString()).not.toBe(deployer.getAddress().toString())
    // Check that they match
    expect(associatedAddress.toString()).to.equal(expectedAddress.toString())

  })

  it.skip("changes the email", async () => {
    try {
      console.log("\n=== Starting email change test ===");
      
      // Check that the deployed account exists
      if (!deployedAccount) {
        throw new Error("Account not deployed successfully in previous test")
      }
      
      // Calculate the new email hash from processed JWT
      const newEmailBytes = processedJwt3.email_bytes
      const newEmailFields = bytesToFields(newEmailBytes)
      const newPreEmailHash = poseidon2Hash(newEmailFields)
      const newEmailHash = poseidon2Hash([BigInt(subHash3), newPreEmailHash])
      
      // Use the deployed account with email to interact with the registry
      console.log("Using deployed account for email change...");
      
      const tx = await emailRegistryContract
        .withWallet(deployedAccount) // Use the deployed account with email
        .methods
        .change_email(emailHash1, processedJwt3)
        .send(options)
        .wait();
      
      console.log("Email change transaction successful:", tx.txHash.toString());
      expect(tx).toBeDefined()
      
      await sendEmptyTxs(registryDeployer, pxe, 2)
      
      // Verify the email was registered correctly
      const newAddress = await emailRegistryContract
        .withWallet(registryDeployer)
        .methods
        .get_associated_address(newEmailHash)
        .simulate()
      
      expect(newAddress.toString()).toBe(deployedAddress.toString())
    } catch (error) {
      console.error("\n=== Email Change Test Failed ===")
      console.error("Error type:", error.constructor.name)
      console.error("Error message:", error.message)
      
      if (error.stack) {
        console.error("Stack trace:", error.stack)
      }
      
      throw error
    }
  })

  it.skip("removes the email", async () => {
    try {
      console.log("\n=== Starting email removal test ===");

      // Calculate email hash for the email we want to remove
      // Using the latest registered email (from the change_email test)
      const emailBytes = processedJwt3.email_bytes
      const emailFields = bytesToFields(emailBytes)
      const preEmailHash = poseidon2Hash(emailFields)
      const emailHash = poseidon2Hash([BigInt(subHash3), preEmailHash])
      
      // Use deployed account to remove the email (important for authorization)
      console.log("Using deployed account for email removal...");
      
      const tx = await emailRegistryContract
        .withWallet(deployedAccount)
        .methods
        .remove_email(emailHash)
        .send(options)
        .wait();
      
      console.log("Email removal transaction successful:", tx.txHash.toString());
      expect(tx).toBeDefined()
      
      await sendEmptyTxs(registryDeployer, pxe, 2)
      
      // Check the email is removed
      try {
        const address = await emailRegistryContract
          .withWallet(registryDeployer)
          .methods
          .get_associated_address(emailHash)
          .simulate()
          
        if (address.toString() === deployedAddress.toString()) {
          throw new Error("Email was not removed!")
        }
        console.log("Email successfully removed from registry")
      } catch (e) {
        // Check if it's the expected "not found" error
        if ((e as Error).message.includes("address does not exist")) {
          console.log("Email successfully removed from registry")
        } else {
          throw e
        }
      }
    } catch (error) {
      console.error("\n=== Email Removal Test Failed ===")
      console.error("Error type:", error.constructor.name)
      console.error("Error message:", error.message)
      
      if (error.stack) {
        console.error("Stack trace:", error.stack)
      }
      
      throw error
    }
  })

   // it("control with normal KernelAccount", async () => {
  //   // Import KernelAccount classes
  //   const { createKernelAccountWallet, EcdsaKAuthenticator } = await import("../../src/kernel/index.js");
    
  //   console.log("\n=== Starting control test with normal KernelAccount ===");
    
  //   // Deploy authenticator for the normal kernel account
  //   console.log("Deploying authenticator...");
  //   const authenticatorContract = (await EcdsaK256ModuleContract.deploy(deployer).send().wait()).contract;
  //   console.log("Authenticator deployed at:", authenticatorContract.address.toString());
    
  //   // Create signing key and auth witness provider
  //   const normalSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer();
  //   const authWitnessProvider = new EcdsaKAuthenticator(
  //     authenticatorContract.address,
  //     normalSigningKey
  //   );
    
  //   // Generate new account key and salt
  //   const normalSecretKey = Fr.random();
  //   const normalSalt = Fr.random();
    
  //   // Get the sponsored FPC address
  //   const sponsoredFpcAddress = await (await getSponsoredFeePaymentMethod(pxe)).getFeePayer()
    
  //   // Create and deploy a normal kernel account
  //   console.log("Creating normal kernel account...");
  //   const normalAccount = await createKernelAccountWallet(
  //     pxe,
  //     normalSecretKey,
  //     authWitnessProvider,
  //     deployer,
  //     normalSalt,
  //     { fpcAddress: sponsoredFpcAddress },
  //     false // Wait for deployment
  //   );
    
  //   console.log("Normal kernel account deployed at:", normalAccount.getAddress().toString());
    
  //   // Register the email with the normal account
  //   console.log("Registering email with normal kernel account...");
    
  //   // Calculate email hash for verification later
  //   const emailBytes = processedJwt3.email_bytes;
  //   const emailFields = bytesToFields(emailBytes);
  //   const preEmailHash = await poseidon2Hash(emailFields);
  //   const emailHash = await poseidon2Hash([BigInt(subHash3), preEmailHash]);
    
  //   // Add email using the normal account
  //   try {
  //     // Create intent action for adding the email
  //     const intentAction = {
  //       caller: normalAccount.getAddress(),
  //       action: emailRegistryContract.methods.add_email(processedJwt3),
  //     };
      
  //     // Create auth witness
  //     console.log("Creating auth witness...");
  //     await normalAccount.createAuthWit(intentAction);
      
  //     // Send the transaction
  //     console.log("Sending add_email transaction...");
  //     const result = await emailRegistryContract
  //       .withWallet(normalAccount)
  //       .methods
  //       .add_email(processedJwt3)
  //       .send(options)
  //       .wait();
      
  //     console.log("Email registration successful:", result.txHash.toString());
      
  //     // Send empty transactions to advance the chain
  //     await sendEmptyTxs(deployer, pxe, 2);
      
  //     // Verify the email was registered correctly
  //     console.log("Verifying email registration...");
  //     const registeredAddress = await emailRegistryContract
  //       .methods
  //       .get_associated_address(emailHash)
  //       .simulate();
      
  //     console.log("Registered address:", registeredAddress.toString());
  //     console.log("Expected address:", normalAccount.getAddress().toString());
      
  //     expect(registeredAddress.toString()).toBe(normalAccount.getAddress().toString());
  //     console.log("Email registration verified successfully!");
      
  //     // Now try to change the email to a new one
  //     console.log("\nChanging email with normal kernel account...");
      
  //     // Create intent action for changing the email
  //     const changeIntentAction = {
  //       caller: normalAccount.getAddress(),
  //       action: emailRegistryContract.methods.change_email(emailHash, processedJwt),
  //     };
      
  //     // Create auth witness
  //     console.log("Creating auth witness for email change...");
  //     await normalAccount.createAuthWit(changeIntentAction);
      
  //     // Send the transaction
  //     console.log("Sending change_email transaction...");
  //     const changeResult = await emailRegistryContract
  //       .withWallet(normalAccount)
  //       .methods
  //       .change_email(emailHash, processedJwt)
  //       .send(options)
  //       .wait();
      
  //     console.log("Email change successful:", changeResult.txHash.toString());
      
  //     // Remove the email
  //     console.log("\nRemoving email with normal kernel account...");
      
  //     // Calculate new email hash for verification
  //     const newEmailBytes = processedJwt.email_bytes;
  //     const newEmailFields = bytesToFields(newEmailBytes);
  //     const newPreEmailHash = await poseidon2Hash(newEmailFields);
  //     const newEmailHash = await poseidon2Hash([BigInt(subHash), newPreEmailHash]);
      
  //     // Create intent action for removing the email
  //     const removeIntentAction = {
  //       caller: normalAccount.getAddress(),
  //       action: emailRegistryContract.methods.remove_email(newEmailHash),
  //     };
      
  //     // Create auth witness
  //     console.log("Creating auth witness for email removal...");
  //     await normalAccount.createAuthWit(removeIntentAction);
      
  //     // Send the transaction
  //     console.log("Sending remove_email transaction...");
  //     const removeResult = await emailRegistryContract
  //       .withWallet(normalAccount)
  //       .methods
  //       .remove_email(newEmailHash)
  //       .send(options)
  //       .wait();
      
  //     console.log("Email removal successful:", removeResult.txHash.toString());
      
  //   } catch (error) {
  //     console.error("\n=== Control Test Failed ===");
  //     console.error("Error type:", error.constructor.name);
  //     console.error("Error message:", error.message);
      
  //     if (error.stack) {
  //       console.error("Stack trace:", error.stack);
  //     }
      
  //     throw error;
  //   }
  // })
})

//TODO: pass in a fake processedJWT,