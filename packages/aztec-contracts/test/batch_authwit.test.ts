import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  computeAuthWitMessageHash,
  AuthWitness,
  NoFeePaymentMethod,
  SentTx,
} from "@aztec/aztec.js"
import { getDeployedTestAccountsWallets } from "@aztec/accounts/testing"
import { TokenContract } from "@aztec/noir-contracts.js/Token"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  createKernelAccountWallet,
  EcdsaKAuthenticator,
  KernelAccountWalletWithKey,
  KernelAuthenticatorInterface,
} from "../src/kernel/index.js"
import { KernelAccountContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import { FeeOptions } from "@aztec/aztec.js/entrypoint"
import { GasSettings } from "@aztec/circuits.js"

// pnpm test test/batch_authwit.test.ts

let pxe: PXE
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountContract

let ecdsaSigningKey: Buffer
let secretKey: Fr

const SALT = Fr.random()

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  deployer = (await getDeployedTestAccountsWallets(pxe))[0]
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
  console.log("SALT: ", SALT.toString())

  // instantiate and deploy KernelAccount contract
  kernelAccount = await createKernelAccountWallet(pxe, secretKey, ecdsaAuthWitnessProvider, SALT)

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  kernelAccountContract = await KernelAccountContract.at(kernelAccount.getAddress(), kernelAccount)
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  it("transact with private authwit batched with tx", async () => {
    const depositContract = (await DepositContract.deploy(deployer).send().wait()).contract
    console.log("depositContract: ", depositContract.address)

    const tokenContract = (
      await TokenContract.deploy(kernelAccount, kernelAccount.getAddress(), "Token", "TKN", 18)
        .send()
        .wait()
    ).contract

    console.log("token: ", tokenContract.address)

    await tokenContract.methods
      .mint_to_private(kernelAccount.getAddress(), kernelAccount.getAddress(), 1000e18)
      .send()
      .wait()

    const kernel_balance = await tokenContract.methods
      .balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("kernel_balance: ", kernel_balance)

    const nonce = Fr.random()
    const depositCall = depositContract
      .withWallet(kernelAccount)
      .methods.deposit_private(kernelAccount.getAddress(), 1e18, nonce, tokenContract.address)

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

    const { txRequest, appPayloadHash, feePayloadHash } =
      await kernelAccount.createTxExecutionRequestReturnPayloadHashes({
        calls: [await depositCall.request()],
        fee: {
          paymentMethod: new NoFeePaymentMethod(),
          gasSettings: GasSettings.default({
            maxFeesPerGas: await pxe.getCurrentBaseFees(),
          }),
        } as FeeOptions,
        authWitnesses: [new AuthWitness(requestHash, [])],
      })

    console.log("txRequest: ", txRequest)
    console.log("appPayloadHash: ", appPayloadHash.toString())
    console.log("feePayloadHash: ", feePayloadHash.toString())

    await kernelAccount.addCapsule([
      appPayloadHash,
      feePayloadHash,
      requestHash,
      Fr.ONE,
      Fr.ONE,
      Fr.ONE,
    ])

    console.log("capsule added")

    const simulatedTx = await kernelAccount.simulateTx(
      txRequest,
      true, // simulatePublic
    )

    console.log("simulated")

    const tx = await kernelAccount.proveTx(txRequest, simulatedTx.privateExecutionResult)
    const txResult = await new SentTx(kernelAccount, kernelAccount.sendTx(tx.toTx())).wait()
    console.log("txHash: ", txResult.txHash.toString())
    expect(txResult.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(kernelAccount)
      .methods.balance_of_private(kernelAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(kernel_balance - BigInt(1e18))
  })
})
