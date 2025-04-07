import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  computeAuthWitMessageHash,
  AuthWitness,
  SentTx,
  deriveKeys,
} from "@aztec/aztec.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { CounterContract } from "@aztec/noir-contracts.js/Counter"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  createKernelAccountWallet,
  EcdsaKAuthenticator,
  KernelAccountWalletWithKey,
  KernelAuthenticatorInterface,
} from "../src/kernel/index.js"
import { KernelAccountWithEmailContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import { sendEmptyTxs, SHARED_MUTABLE_DELAY } from "../src/kernel/utils/index.js"
import { Ecdsa } from "@aztec/foundation/crypto"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../src/fee/sponsored_feepament_method.js"
import { getSponsoredFPCAddress } from "../src/fee/sponsored_fpc.js"
import { padDeploymentArgs } from "../src/kernel/utils/padder.js"


// pnpm test test/kernel.test.ts

//start the sandbox normally with "aztec start --sandbox"

let pxe: PXE
let feePaymentMethod: SponsoredFeePaymentMethod
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountWithEmailContract

let ecdsaSigningKey: Buffer
let secretKey: Fr

const SALT = Fr.random()

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  deployer = (await getDeployedTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress())

  console.log("pxe info: ", await pxe.getPXEInfo())
  console.log("pxe node info: ", await pxe.getNodeInfo())

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  // deploy Validators
  //becuase this account holds notes now it needs to be deployed using deployWithPublicKeys,
  const ecdsaSecret = Fr.random()
  const ecdsaPublicKey = (await deriveKeys(ecdsaSecret)).publicKeys
  ecdsaAuthenticatorContract = (
    await EcdsaK256ModuleContract.deployWithPublicKeys(ecdsaPublicKey, deployer)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()
  ).contract

  await pxe.registerContract({
    instance: ecdsaAuthenticatorContract.instance,
    artifact: EcdsaK256ModuleContract.artifact,
  })

  await pxe.registerAccount(ecdsaSecret, await ecdsaAuthenticatorContract.partialAddress)

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())


  ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
    ecdsaAuthenticatorContract.address,
    ecdsaSigningKey,
  )

  secretKey = Fr.random()
  console.log("secretKey: ", secretKey.toString())
  console.log("SALT: ", SALT.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await createKernelAccountWallet(
    pxe,
    secretKey,
    ecdsaAuthWitnessProvider,
    deployer,
    ecdsaSigningKey,
    SALT,
    { fpcAddress: await getSponsoredFPCAddress() }
  )

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  kernelAccountContract = await KernelAccountWithEmailContract.at(
    kernelAccount.getAddress(),
    kernelAccount,
  )
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())

  await pxe.registerAccount(secretKey, kernelAccount.getCompleteAddress().partialAddress)
  await pxe.registerContract({
    instance: kernelAccountContract.instance,
    artifact: KernelAccountWithEmailContract.artifact,
  })

}, TIMEOUT)

describe("E2E Batcher setup", () => {

  it.skip("should see what the index is for the public keys", async () => {
    const index = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()
    console.log("index: ", index)

    const tx = await ecdsaAuthenticatorContract.methods
      .is_installed_value(kernelAccount.getAddress())
      .simulate()
    console.log("tx: ", tx)

  // it.skip("should call the test constructor", async () => {
  //   const tx = await kernelAccount.initTestKernelAccount({ fee: { paymentMethod: feePaymentMethod } })
  //   console.log("tx: ", tx)
  })

  it.skip("should successfully installed ecdsa authenticator", async () => {

    // const newInstance = await KernelAccountWithEmailContract.at(kernelAccount.getAddress(), kernelAccount)
    const register = await kernelAccount.registerContract({
      instance: kernelAccountContract.instance,
      artifact: KernelAccountWithEmailContract.artifact,
    })
    console.log("register: ", register)
    const isInstalled_Acc = await kernelAccountContract.methods
      .is_authenticator_enabled(ecdsaAuthenticatorContract.address)
      .simulate()
    expect(isInstalled_Acc).toBe(true)

    const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
      .is_installed_value(kernelAccount.getAddress())
      .simulate()
    expect(isInstalled_Mod).toBe(true)

    const signingPublicKey = new Ecdsa().computePublicKey(ecdsaAuthWitnessProvider.getAuthKey())

    console.log("signingPublicKey: ", signingPublicKey)

    const public_keys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()

    console.log("public_keys: ", public_keys)

    const contractMetadata = await pxe.getContractMetadata(kernelAccount.getAddress())
    if (
      contractMetadata.contractInstance &&
      contractMetadata.contractInstance.originalContractClassId
    ) {
      const contractClassMetadata = await pxe.getContractClassMetadata(
        contractMetadata.contractInstance.originalContractClassId,
      )

      console.log(
        "contractClassMetadata: ",
        contractClassMetadata.isContractClassPubliclyRegistered,
      )
      expect(contractClassMetadata.isContractClassPubliclyRegistered).toBe(true)
    }

    console.log("isContractPubliclyDeployed: ", contractMetadata.isContractPubliclyDeployed)
    expect(contractMetadata.isContractPubliclyDeployed).toBe(true)

    console.log("isContractInitialized: ", contractMetadata.isContractInitialized)
    expect(contractMetadata.isContractInitialized).toBe(true)
  })

  it.skip("transact with ecdsa authenticator", async () => {
    const counter = (
      await CounterContract.deploy(deployer, 0, kernelAccount.getAddress())
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract

    console.log("counter: ", counter.address)

    const countBefore = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()
    console.log("countBefore: ", countBefore)

    const tx = await counter
      .withWallet(kernelAccount)
      .methods.increment(kernelAccount.getAddress(), kernelAccount.getAddress())
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const countAfter = await counter.methods.get_counter(kernelAccount.getAddress()).simulate()
    console.log("countAfter: ", countAfter)

    expect(countAfter).toBe(countBefore + 1n)
  })

  it.skip("transact with private authwit", async () => {
    const depositContract = (
      await DepositContract.deploy(deployer)
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract
    console.log("depositContract: ", depositContract.address)

    const tokenContract = (
      await TokenContract.deploy(kernelAccount, kernelAccount.getAddress(), "Token", "TKN", 18)
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract

    console.log("token: ", tokenContract.address)

    await tokenContract.methods
      .mint_to_private(kernelAccount.getAddress(), kernelAccount.getAddress(), 1000e18)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()

    const kernel_balance = await tokenContract.methods
      .balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("kernel_balance: ", kernel_balance)

    const nonce = Fr.random()
    const depositCall = await depositContract
      .withWallet(kernelAccount)
      .methods.deposit_private(kernelAccount.getAddress(), 1e18, nonce, tokenContract.address)
      .request()

    const intentAction = {
      caller: depositContract.address,
      action: tokenContract.methods.transfer_in_private(
        kernelAccount.getAddress(),
        depositContract.address,
        1e18,
        nonce,
      ),
    }

    const requestHash = await computeAuthWitMessageHash(intentAction, {
      chainId: kernelAccount.getChainId(),
      version: kernelAccount.getVersion(),
    })

    console.log("requestHash: ", requestHash.toString())

    // creating authwit for the tx hash, optionally along with non-tx msg hashes
    const txRequest = await kernelAccount.createTxExecutionRequest(
      {
        calls: depositCall.calls,
        authWitnesses: [new AuthWitness(requestHash, [])],
        capsules: [],
        extraHashedArgs: [],
      },
      {
        paymentMethod: await getSponsoredFeePaymentMethod(pxe),
        gasSettings: GasSettings.default({
          maxFeesPerGas: await pxe.getCurrentBaseFees(),
        }),
      },
      {},
    )

    const simulatedTx = await kernelAccount.simulateTx(
      txRequest,
      false, // simulatePublic
      undefined, // Set a specific msgSender if needed
      false, // skipTxValidation
      false, // skipFeeEnforcement
    )
    const provenTx = await kernelAccount.proveTx(txRequest, simulatedTx.privateExecutionResult)
    const tx = await new SentTx(kernelAccount, kernelAccount.sendTx(provenTx.toTx())).wait()
    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(kernelAccount)
      .methods.balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(kernel_balance - BigInt(1e18))
  })

  it.skip("rotate key", async () => {
    const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // Convert the signing key to public key and pad it for the rotate method
    const signingPublicKey = await new Ecdsa().computePublicKey(newSigningKey)
    // Use padDeploymentArgs function to create the padded array expected by rotate
    const paddedSigningKey = padDeploymentArgs(signingPublicKey)

    //get the current public key
    const currentPubKeys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()
    console.log("currentPubKeys: ", currentPubKeys)

    const tx = await ecdsaAuthenticatorContract.withWallet(kernelAccount)
      .methods.rotate(paddedSigningKey)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()
    console.log("tx: ", tx.txHash.toString())

    // process 1 block to make sure the change is reflected
    await sendEmptyTxs(deployer, pxe, 1)

    try {
      const isInstalled_Value = await ecdsaAuthenticatorContract.methods
        .is_installed_value(kernelAccount.getAddress())
        .simulate()
      console.log("isInstalled_Value: ", isInstalled_Value)
    } catch (error) {
      console.log("error: ", error)
    }

    const newPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    // should be different key values
    console.log("newPubKeys: ", newPubKeys)

    const signingPubKeys = await new Ecdsa().computePublicKey(newSigningKey)
    const signingPubKeysX = Array.from(signingPubKeys.subarray(0, 32), (byte) => BigInt(byte))
    const signingPubKeysY = Array.from(signingPubKeys.subarray(32, 64), (byte) => BigInt(byte))

    const fetchedPubkey = {
      x: signingPubKeysX,
      y: signingPubKeysY,
    }

    expect(arePubkeysEqual(fetchedPubkey, newPubKeys)).toBe(true)
  })

  it("uninstall", async () => {
    // await kernelAccount.uninstallAuthenticator({ fee: { paymentMethod: feePaymentMethod } })
    //check installed
    const isInstalled = await ecdsaAuthenticatorContract.withWallet(kernelAccount).methods
      .is_installed_value(kernelAccount.getAddress())
      .simulate()
    console.log("isInstalled: ", isInstalled)

    const tx = await ecdsaAuthenticatorContract.withWallet(kernelAccount).methods
      .uninstall()
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()
    console.log("tx: ", tx.txHash.toString())

    // const tx = await kernelAccountContract.methods
    //   .uninstall_authenticator(ecdsaAuthenticatorContract.address)
    //   .send({ fee: { paymentMethod: feePaymentMethod } })
    //   .wait()
    // console.log("tx: ", tx.txHash.toString())

    // await sendEmptyTxs(deployer, pxe, 3)

    const zeroPubKeys = await ecdsaAuthenticatorContract
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()
    // should be empty key values
    console.log("zeroPubKeys: ", zeroPubKeys)

    //or failing, guess that is ok

    const expectedZeroPubKeys = {
      x: Array(32).fill(BigInt(0)),
      y: Array(32).fill(BigInt(0)),
    }

    expect(arePubkeysEqual(expectedZeroPubKeys, zeroPubKeys)).toBe(true)
  })

  it.skip("install different authenticator", async () => {
    // await kernelAccount.installAuthenticator()
    // // process 1 block to make sure the change is reflected
    // await advanceBlock()
  })

  it.skip("re-install the same authenticator", async () => {
    // TODO: this only works if another authenticator is installed and
    // authwit generation/validation has be performed with another authenticator

    // re-install the original ecdsa authenticator
    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )
    await kernelAccount.installAuthenticator(ecdsaAuthWitnessProvider)

    // process 1 block to make sure the change is reflected
    await sendEmptyTxs(deployer, pxe, 3)

    const signingPubKeys = await ecdsaAuthenticatorContract
      .withWallet(kernelAccount)
      .methods.view_public_keys(kernelAccount.getAddress())
      .simulate()

    const _originalPubKeys = await new Ecdsa().computePublicKey(
      ecdsaAuthWitnessProvider.getAuthKey(),
    )
    const originalPubKeysX = Array.from(_originalPubKeys.subarray(0, 32), (byte) => BigInt(byte))
    const originalPubKeysY = Array.from(_originalPubKeys.subarray(32, 64), (byte) => BigInt(byte))

    const originalPubKeys = {
      x: originalPubKeysX,
      y: originalPubKeysY,
    }

    expect(arePubkeysEqual(signingPubKeys, originalPubKeys)).toBe(true)
  })
})

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
function arePubkeysEqual(
  pubkey1: { x: bigint[]; y: bigint[] },
  pubkey2: { x: bigint[]; y: bigint[] },
): boolean {
  if (pubkey1.x.length !== 32 || pubkey1.y.length !== 32) {
    throw new Error("pubkey1 has invalid length")
  }

  if (pubkey2.x.length !== 32 || pubkey2.y.length !== 32) {
    throw new Error("pubkey2 has invalid length")
  }

  for (let i = 0; i < 32; i++) {
    if (pubkey1.x[i] !== pubkey2.x[i] || pubkey1.y[i] !== pubkey2.y[i]) {
      return false
    }
  }

  return true
}
