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
  AztecNode,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { EasyPrivateVotingContract } from "@aztec/noir-contracts.js/EasyPrivateVoting"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  EcdsaKAuthenticator,
  KernelAccountWalletWithKey,
  KernelAuthenticatorInterface,
} from "../src/kernel/index.js"
import { KernelAccountContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import { padDeploymentArgs, sendEmptyTxs, SHARED_MUTABLE_DELAY } from "../src/utils/index.js"
import { Ecdsa } from "@aztec/foundation/crypto"
import { GasSettings } from "@aztec/stdlib/gas"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../src/fee/sponsored_feepayment_method.js"
import { getSponsoredFPCAddress } from "../src/fee/sponsored_fpc.js"
import { createAztecNode, deployToken } from "./helper.js"
import { createLogger } from "@aztec/foundation/log"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { simulatePublicCall } from "../src/utils/simulatePublic.js"
import { ContractService, KernelAccountService } from "../src/services/index.js"
import {
  TokenContract,
  TokenContractArtifact,
} from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"

// enable env with dotenv
import dotenv from "dotenv"
dotenv.config()

// pnpm test test/kernel.test.ts

//start the sandbox normally with "aztec start --sandbox"

let pxe: PXE
let feePaymentMethod: SponsoredFeePaymentMethod
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: KernelAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let kernelAccount: KernelAccountWalletWithKey
let kernelAccountContract: KernelAccountContract
let aztecNode: AztecNode
let kernelAccountService: KernelAccountService
let ecdsaSigningKey: Buffer
let secretKey: Fr
let contractService: ContractService

const SALT = Fr.random()
const MONEY = 1000

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  aztecNode = await createAztecNode(SANDBOX_URL)

  deployer = (await getInitialTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress().toString())
  contractService = ContractService.getInstance(
    aztecNode,
    pxe,
    "sandbox",
    process.env.USE_LOCAL_ARTIFACT === "true"
      ? {
          useHardcodedArtifact: true,
          useLocalArtifactForToken: true,
        }
      : undefined,
  )

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  kernelAccountService = new KernelAccountService(pxe, aztecNode)

  const pre_artifact = await import(
    "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
  // deploy Validators
  ecdsaAuthenticatorContract = (
    await EcdsaK256ModuleContract.deploy(deployer, artifact)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()
  ).contract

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
  const {
    kernelAccount: kernelAccountWallet,
    txHash,
    txPromise,
  } = await kernelAccountService.createKernelAccountWallet(
    secretKey,
    ecdsaAuthWitnessProvider,
    deployer,
    {
      salt: SALT,
      feeOps: { fpcAddress: await getSponsoredFPCAddress() },
    },
  )
  await txHash
  await txPromise
  kernelAccount = kernelAccountWallet

  console.log("kernelAccount: ", kernelAccount.getAddress().toString())

  //load kernelAccountartifact
  const kernelAccountArtifact = await contractService.getArtifactForContract("kernelAccount")

  kernelAccountContract = await KernelAccountContract.at(
    kernelAccount.getAddress(),
    kernelAccountArtifact,
    kernelAccount,
  )
  console.log("kernelAccountContract: ", kernelAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  it("should successfully installed ecdsa authenticator", async () => {
    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    const isInstalled_Acc = await kernelAccountContract.methods
      .is_authenticator_enabled(ecdsaAuthenticatorContract.address)
      .simulate()
    console.log("isInstalled_Acc: ", isInstalled_Acc)
    expect(isInstalled_Acc).toBe(true)

    const isInitialized_Acc = await kernelAccountContract.methods.is_initialized().simulate()
    console.log("isInitialized_Acc: ", isInitialized_Acc)
    expect(isInitialized_Acc).toBe(true)

    // const currentDelay = await kernelAccountContract.methods
    //   .get_current_authenticator_enabled_delay(ecdsaAuthenticatorContract.address)
    //   .simulate()
    // expect(currentDelay).toBe(BigInt(SHARED_MUTABLE_DELAY))

    const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
      .is_installed(kernelAccount.getAddress())
      .simulate()
    console.log("isInstalled_Mod: ", isInstalled_Mod)
    expect(isInstalled_Mod).toBe(true)

    const currentDelay_Mod = await ecdsaAuthenticatorContract.methods
      .get_current_pubkey_index_delay(kernelAccount.getAddress())
      .simulate()
    console.log("currentDelay_Mod: ", currentDelay_Mod)
    expect(currentDelay_Mod).toBe(BigInt(SHARED_MUTABLE_DELAY))

    const signingPublicKey = await new Ecdsa().computePublicKey(
      ecdsaAuthWitnessProvider.getAuthKey(),
    )

    console.log("signingPublicKey: ", signingPublicKey)

    const public_keys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(kernelAccount.getAddress())
      .simulate()

    console.log("public_keys: ", public_keys)

    const contractMetadata = await pxe.getContractMetadata(kernelAccount.getAddress())
    console.log("contractMetadata: ", contractMetadata)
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
    expect(contractMetadata.isContractInitialized).toBe(false)
  })

  // it("should fail to re-initialize the kernel account", async () => {
  //   console.log("try re-initializing the kernel account..")
  //   await expect(
  //     kernelAccountContract.methods
  //       .constructor_no_email(ecdsaAuthenticatorContract.address, padDeploymentArgs([Fr.ZERO]))
  //       .send({ fee: { paymentMethod: feePaymentMethod } })
  //       .wait(),
  //     // ).rejects.toThrow("Invalid tx: Existing nullifier")
  //   ).rejects.toThrow("Invalid tx: Invalid expiration timestamp, Existing nullifier")
  // })

  it("transact with ecdsa authenticator", async () => {
    // 1. deployment tx
    const voting = (
      await EasyPrivateVotingContract.deploy(kernelAccount, kernelAccount.getAddress())
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract

    console.log("voting: ", voting.address)

    const voteBefore = await voting.methods.get_vote(kernelAccount.getAddress()).simulate()
    console.log("voteBefore: ", voteBefore)

    // 2. normal tx
    const tx = await voting
      .withWallet(kernelAccount)
      .methods.cast_vote(kernelAccount.getAddress())
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const voteAfter = await voting.methods.get_vote(kernelAccount.getAddress()).simulate()
    console.log("voteAfter: ", voteAfter)

    expect(voteAfter).toBe(voteBefore + 1n)
  })

  // it("transact with private authwit", async () => {
  //   const depositArtifactJson = await import(
  //     "../src/artifacts/target/deposit/deposit_contract-Deposit.json"
  //   )
  //   const depositContract = (
  //     await DepositContract.deploy(
  //       deployer,
  //       loadContractArtifact(depositArtifactJson as unknown as NoirCompiledContract),
  //     )
  //       .send({ fee: { paymentMethod: feePaymentMethod } })
  //       .wait()
  //   ).contract
  //   console.log("depositContract: ", depositContract.address)

  //   const { contract: tokenContract } = await deployToken(
  //     kernelAccount,
  //     BigInt(MONEY),
  //     undefined,
  //     "Token",
  //     "TKN",
  //     18,
  //     pxe,
  //   )

  //   console.log("token: ", tokenContract.address)

  //   await tokenContract.methods
  //     .mint_to_private(kernelAccount.getAddress(), kernelAccount.getAddress(), 1000e18)
  //     .send({ fee: { paymentMethod: feePaymentMethod } })
  //     .wait()

  //   const kernel_balance = await tokenContract.methods
  //     .balance_of_private(kernelAccount.getAddress())
  //     .simulate()
  //   console.log("kernel_balance: ", kernel_balance)

  //   const nonce = Fr.random()
  //   const depositCall = depositContract
  //     .withWallet(kernelAccount)
  //     .methods.deposit_private(kernelAccount.getAddress(), 1e18, nonce, tokenContract.address)

  //   const intentAction = {
  //     caller: depositContract.address,
  //     action: tokenContract.methods.transfer_private_to_private(
  //       kernelAccount.getAddress(),
  //       depositContract.address,
  //       1e18,
  //       nonce,
  //     ),
  //   }

  //   const requestHash = await computeAuthWitMessageHash(intentAction, {
  //     chainId: kernelAccount.getChainId(),
  //     version: kernelAccount.getVersion(),
  //   })

  //   console.log("requestHash: ", requestHash.toString())

  //   const provenTx = await depositCall.prove({
  //     authWitnesses: [new AuthWitness(requestHash, [])],
  //     capsules: [],
  //     fee: {
  //       paymentMethod: feePaymentMethod,
  //       gasSettings: GasSettings.default({
  //         maxFeesPerGas: await pxe.getCurrentBaseFees(),
  //       }),
  //     },
  //     txNonce: Fr.random(),
  //   })

  //   const tx = await new SentTx(kernelAccount, () => kernelAccount.sendTx(provenTx)).wait()
  //   console.log("tx: ", tx!.txHash.toString())

  //   expect(tx.status).toBe(TxStatus.SUCCESS)

  //   const balanceAfter = await tokenContract
  //     .withWallet(kernelAccount)
  //     .methods.balance_of_private(kernelAccount.getAddress())
  //     .simulate()
  //   console.log("balanceAfter: ", balanceAfter)

  //   expect(balanceAfter).toBe(kernel_balance - BigInt(1e18))
  // })

  // it("simulate public calls", async () => {
  //   const logger = createLogger("sim_pub")

  //   const paymentMethod = await getSponsoredFeePaymentMethod(pxe)

  //   const {
  //     contract,
  //     instance: bananaCoinInstance,
  //     artifact: bananaCoinArtifact,
  //   } = await deployToken(kernelAccount, BigInt(MONEY), logger, "Banana", "BAN", 18, pxe)
  //   const bananaCoin = contract
  //   console.log("deployed banana coin x")

  //   const bananaInstance = await TokenContract.at(bananaCoin.address, kernelAccount)

  //   await bananaInstance.methods
  //     .mint_to_public(kernelAccount.getAddress(), MONEY)
  //     .send({ fee: { paymentMethod } })
  //     .wait()

  //   const args = [kernelAccount.getAddress().toField()]
  //   const functionSignature = "balance_of_public((Field))"

  //   // wait 3 seconds
  //   await new Promise((resolve) => setTimeout(resolve, 3000))

  //   const result = await simulatePublicCall(
  //     kernelAccount,
  //     TokenContractArtifact,
  //     functionSignature,
  //     bananaCoin.address,
  //     args,
  //   )

  //   console.log("result: ", BigInt(result.toString()))
  //   expect(BigInt(result.toString())).toBe(BigInt(MONEY))
  // })

  // it("uninstall", async () => {
  //   await kernelAccount.uninstallAuthenticator({ fee: { paymentMethod: feePaymentMethod } })

  //   await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

  //   const zeroPubKeys = await ecdsaAuthenticatorContract
  //     .withWallet(kernelAccount)
  //     .methods.view_public_keys(kernelAccount.getAddress())
  //     .simulate()
  //   // should be empty key values
  //   console.log("zeroPubKeys: ", zeroPubKeys)

  //   const expectedZeroPubKeys = {
  //     x: Array(32).fill(BigInt(0)),
  //     y: Array(32).fill(BigInt(0)),
  //   }

  //   expect(arePubkeysEqual(expectedZeroPubKeys, zeroPubKeys)).toBe(true)
  // })

  // // TODO: rotate with auth mod service.

  // it.skip("install different authenticator", async () => {
  //   // await kernelAccount.installAuthenticator()
  //   // // process 1 block to make sure the change is reflected
  //   // await advanceBlock()
  // })

  // it.skip("re-install the same authenticator", async () => {
  //   // TODO: this only works if another authenticator is installed and
  //   // authwit generation/validation has be performed with another authenticator

  //   // re-install the original ecdsa authenticator
  //   ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
  //     ecdsaAuthenticatorContract.address,
  //     ecdsaSigningKey,
  //   )
  //   await kernelAccount.installAuthenticator(ecdsaAuthWitnessProvider)

  //   // process 1 block to make sure the change is reflected
  //   // await sendEmptyTxs(deployer, pxe, 3)

  //   const signingPubKeys = await ecdsaAuthenticatorContract
  //     .withWallet(kernelAccount)
  //     .methods.view_public_keys(kernelAccount.getAddress())
  //     .simulate()

  //   const _originalPubKeys = await new Ecdsa().computePublicKey(
  //     ecdsaAuthWitnessProvider.getAuthKey(),
  //   )
  //   const originalPubKeysX = Array.from(_originalPubKeys.subarray(0, 32), (byte) => BigInt(byte))
  //   const originalPubKeysY = Array.from(_originalPubKeys.subarray(32, 64), (byte) => BigInt(byte))

  //   const originalPubKeys = {
  //     x: originalPubKeysX,
  //     y: originalPubKeysY,
  //   }

  //   expect(arePubkeysEqual(signingPubKeys, originalPubKeys)).toBe(true)
  // })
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
