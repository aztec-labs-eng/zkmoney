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
  ObsidionAccountWalletWithKey,
  ObsidionAuthenticatorInterface,
} from "../src/obsidion/index.js"
import { ObsidionAccountContract, EcdsaK256ModuleContract } from "../src/artifacts/index.js"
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
import { ContractService } from "../src/services/ContractService.js"
import { ObsidionAccountService } from "../src/services/ObsidionAccountService.js"
import {
  TokenContract,
  TokenContractArtifact,
} from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import { profile } from "./utils/profiler.js"
import { shouldProfile } from "./utils/testFlags.js"

import dotenv from "dotenv"
dotenv.config()

// pnpm test test/obsidion.test.ts

//start the sandbox normally with "aztec start --sandbox"

let pxe: PXE
let feePaymentMethod: SponsoredFeePaymentMethod
let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let obsidionAccount: ObsidionAccountWalletWithKey
let obsidionAccountContract: ObsidionAccountContract
let aztecNode: AztecNode
let obsidionAccountService: ObsidionAccountService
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
  contractService = ContractService.getInstance(aztecNode, pxe, "sandbox")

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  obsidionAccountService = new ObsidionAccountService(pxe, aztecNode)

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

  // instantiate and deploy ObsidionAccount contract
  const {
    obsidionAccount: obsidionAccountWallet,
    txHash,
    txPromise,
  } = await obsidionAccountService.createObsidionAccountWallet(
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
  obsidionAccount = obsidionAccountWallet

  console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

  //load obsidionAccountartifact
  const obsidionAccountArtifact = await contractService.getArtifactForContract("kernelAccount")

  obsidionAccountContract = await ObsidionAccountContract.at(
    obsidionAccount.getAddress(),
    obsidionAccountArtifact,
    obsidionAccount,
  )
  console.log("obsidionAccountContract: ", obsidionAccountContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  it("should successfully installed ecdsa authenticator", async () => {
    const isInstalled_Acc = await obsidionAccountContract.methods
      .is_authenticator_enabled(ecdsaAuthenticatorContract.address)
      .simulate()
    expect(isInstalled_Acc).toBe(true)

    const isInitialized_Acc = await obsidionAccountContract.methods.is_initialized().simulate()
    expect(isInitialized_Acc).toBe(true)

    const currentDelay = await obsidionAccountContract.methods
      .get_current_authenticator_enabled_delay(ecdsaAuthenticatorContract.address)
      .simulate()
    expect(currentDelay).toBe(BigInt(SHARED_MUTABLE_DELAY))

    const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
      .is_installed(obsidionAccount.getAddress())
      .simulate()
    expect(isInstalled_Mod).toBe(true)

    const currentDelay_Mod = await ecdsaAuthenticatorContract.methods
      .get_current_pubkey_index_delay(obsidionAccount.getAddress())
      .simulate()
    expect(currentDelay_Mod).toBe(BigInt(SHARED_MUTABLE_DELAY))

    const signingPublicKey = new Ecdsa().computePublicKey(ecdsaAuthWitnessProvider.getAuthKey())

    console.log("signingPublicKey: ", signingPublicKey)

    const public_keys = await ecdsaAuthenticatorContract.methods
      .view_public_keys(obsidionAccount.getAddress())
      .simulate()

    console.log("public_keys: ", public_keys)

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata: ", contractMetadata)
    if (
      contractMetadata.contractInstance &&
      contractMetadata.contractInstance.originalContractClassId
    ) {
      const contractClassMetadata = await pxe.getContractClassMetadata(
        contractMetadata.contractInstance.originalContractClassId,
      )

      console.log(
        "isContractClassPubliclyRegistered: ",
        contractClassMetadata.isContractClassPubliclyRegistered,
      )
      expect(contractClassMetadata.isContractClassPubliclyRegistered).toBe(true)
    }

    console.log("isContractPubliclyDeployed: ", contractMetadata.isContractPubliclyDeployed)
    expect(contractMetadata.isContractPubliclyDeployed).toBe(true)

    console.log("isContractInitialized: ", contractMetadata.isContractInitialized)
    expect(contractMetadata.isContractInitialized).toBe(false)
  })

  // it("transact with ecdsa authenticator", async () => {
  //   // 1. deployment tx
  //   const voting = (
  //     await EasyPrivateVotingContract.deploy(obsidionAccount, obsidionAccount.getAddress())
  //       .send({ fee: { paymentMethod: feePaymentMethod } })
  //       .wait()
  //   ).contract

  //   console.log("voting: ", voting.address)

  //   const voteBefore = await voting.methods.get_vote(obsidionAccount.getAddress()).simulate()
  //   console.log("voteBefore: ", voteBefore)

  //   // 2. normal tx
  //   const tx = await voting
  //     .withWallet(obsidionAccount)
  //     .methods.cast_vote(obsidionAccount.getAddress())
  //     .send({ fee: { paymentMethod: feePaymentMethod } })
  //     .wait()

  //   expect(tx.status).toBe(TxStatus.SUCCESS)

  //   const voteAfter = await voting.methods.get_vote(obsidionAccount.getAddress()).simulate()
  //   console.log("voteAfter: ", voteAfter)

  //   expect(voteAfter).toBe(voteBefore + 1n)
  // })

  it("transact with private authwit", async () => {
    const depositArtifactJson = await import(
      "../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    const depositContract = (
      await DepositContract.deploy(
        deployer,
        loadContractArtifact(depositArtifactJson as unknown as NoirCompiledContract),
      )
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract
    console.log("depositContract: ", depositContract.address)

    const { contract: tokenContract } = await deployToken(
      obsidionAccount,
      BigInt(10e18),
      undefined,
      "Token",
      "TKN",
      18,
      pxe,
    )

    console.log("token: ", tokenContract.address)

    const obsidion_balance = await tokenContract.methods
      .balance_of_private(obsidionAccount.getAddress())
      .simulate()
    console.log("obsidion_balance: ", obsidion_balance)

    const nonce = Fr.random()
    const depositCall = depositContract
      .withWallet(obsidionAccount)
      .methods.deposit_private(obsidionAccount.getAddress(), 1e18, nonce, tokenContract.address)

    const intentAction = {
      caller: depositContract.address,
      action: tokenContract.methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        depositContract.address,
        1e18,
        nonce,
      ),
    }

    const requestHash = await computeAuthWitMessageHash(intentAction, {
      chainId: obsidionAccount.getChainId(),
      version: obsidionAccount.getVersion(),
    })

    console.log("requestHash: ", requestHash.toString())

    const options = {
      fee: { paymentMethod: feePaymentMethod },
      authWitnesses: [new AuthWitness(requestHash, [])],
    }

    if (shouldProfile()) await profile(depositCall, options)

    const provenTx = await depositCall.prove({
      authWitnesses: [new AuthWitness(requestHash, [])],
      capsules: [],
      fee: {
        paymentMethod: feePaymentMethod,
        gasSettings: GasSettings.default({
          maxFeesPerGas: await pxe.getCurrentBaseFees(),
        }),
      },
      nonce: Fr.random(),
    })

    const tx = await new SentTx(obsidionAccount, obsidionAccount.sendTx(provenTx)).wait()
    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionAccount)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(obsidion_balance - BigInt(1e18))
  })
  return

  it("uninstall", async () => {
    await obsidionAccount.uninstallAuthenticator({ fee: { paymentMethod: feePaymentMethod } })

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    const zeroPubKeys = await ecdsaAuthenticatorContract
      .withWallet(obsidionAccount)
      .methods.view_public_keys(obsidionAccount.getAddress())
      .simulate()
    // should be empty key values
    console.log("zeroPubKeys: ", zeroPubKeys)

    const expectedZeroPubKeys = {
      x: Array(32).fill(BigInt(0)),
      y: Array(32).fill(BigInt(0)),
    }

    expect(arePubkeysEqual(expectedZeroPubKeys, zeroPubKeys)).toBe(true)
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
