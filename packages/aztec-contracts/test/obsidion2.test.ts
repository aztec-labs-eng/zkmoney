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
  deployInstance,
  registerContractClass,
} from "@aztec/aztec.js"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { EasyPrivateVotingContract } from "@aztec/noir-contracts.js/EasyPrivateVoting"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  EcdsaKAuthenticator,
  ObsidionAccountWalletWithKey,
  ObsidionAuthenticatorInterface,
} from "../src/obsidion2/index.js"
import {
  ObsidionAccount2Contract,
  EcdsaK256Module2Contract,
  ObsidionAccount2ContractArtifact,
} from "../src/artifacts/index.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import {
  ACCOUNT_ADDRESS_SALT,
  padDeploymentArgs,
  sendEmptyTxs,
  SHARED_MUTABLE_DELAY,
} from "../src/utils/index.js"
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
import { ContractService, ObsidionAccountService2 } from "../src/services/index.js"
import {
  TokenContract,
  TokenContractArtifact,
} from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import ObsidionAccountContractArtifact from "../contracts/_account/target/_obsidion_account-ObsidionAccount2.json"
// pnpm test test/obsidion.test.ts

//start the sandbox normally with "aztec start --sandbox"

let pxe: PXE
let feePaymentMethod: SponsoredFeePaymentMethod
let ecdsaAuthenticatorContract: EcdsaK256Module2Contract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface
let deployer: AccountWalletWithSecretKey
let obsidionAccount: ObsidionAccountWalletWithKey
let obsidionAccountContract: ObsidionAccount2Contract
let aztecNode: AztecNode
let obsidionAccountService: ObsidionAccountService2
let ecdsaSigningKey: Buffer
let secretKey: Fr
let votingContract: EasyPrivateVotingContract

// TODO:
// 1. rotate logic:
// 2. install logic:
// 3. uninstall logic:
// 3. write-up:

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  aztecNode = await createAztecNode(SANDBOX_URL)

  deployer = (await getInitialTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress().toString())

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  obsidionAccountService = new ObsidionAccountService2(pxe, aztecNode)

  // deploy Validators
  ecdsaAuthenticatorContract = // await EcdsaK256Module2Contract.deploy(deployer, artifact)
    (
      await EcdsaK256Module2Contract.deploy(deployer)
        .send({ fee: { paymentMethod: feePaymentMethod }, skipPublicDeployment: false })
        .wait()
    ).contract

  const contractMetadata = await pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
  console.log("isContractPubliclyDeployed: ", contractMetadata.isContractPubliclyDeployed)

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
}, TIMEOUT)

describe("E2E Batcher setup", () => {
  // it("should successfully installed ecdsa authenticator", async () => {
  //   ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  //   ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
  //     ecdsaAuthenticatorContract.address,
  //     ecdsaSigningKey,
  //   )

  //   secretKey = Fr.random()
  //   console.log("secretKey: ", secretKey.toString())
  //   console.log("SALT: ", ACCOUNT_ADDRESS_SALT.toString())

  //   // instantiate and deploy ObsidionAccount contract
  //   const {
  //     obsidionAccount: obsidionAccountWallet,
  //     txHash,
  //     txPromise,
  //   } = await obsidionAccountService.createObsidionAccountWallet(
  //     secretKey,
  //     ecdsaAuthWitnessProvider,
  //     deployer,
  //     {
  //       salt: ACCOUNT_ADDRESS_SALT,
  //       feeOps: { fpcAddress: await getSponsoredFPCAddress() },
  //     },
  //   )
  //   await txHash
  //   await txPromise
  //   obsidionAccount = obsidionAccountWallet

  //   console.log("obsidionAccount: ", obsidionAccount.getAddress().toString())

  //   // //load obsidionAccountartifact
  //   // const obsidionAccountArtifact = await contractService.getArtifactForContract("kernelAccount")

  //   obsidionAccountContract = await ObsidionAccount2Contract.at(
  //     obsidionAccount.getAddress(),
  //     // obsidionAccountArtifact,
  //     // loadContractArtifact(ObsidionAccountContractArtifact as unknown as NoirCompiledContract),
  //     obsidionAccount,
  //   )
  //   console.log("obsidionAccountContract: ", obsidionAccountContract.address.toString())

  //   const isInstalled_Acc = await obsidionAccountContract.methods
  //     .is_authenticator_enabled(ecdsaAuthenticatorContract.address)
  //     .simulate()
  //   console.log("isInstalled_Acc: ", isInstalled_Acc)
  //   // expect(isInstalled_Acc).toBe(true)

  //   // const isInitialized_Acc = await obsidionAccountContract.methods.is_initialized().simulate()
  //   // expect(isInitialized_Acc).toBe(true)

  //   // this method can't be unconstrained for some reason
  //   // const currentDelay = await obsidionAccountContract.methods
  //   //   .get_current_authenticator_enabled_delay(ecdsaAuthenticatorContract.address)
  //   //   .simulate()
  //   // console.log("currentDelay: ", currentDelay)
  //   // expect(currentDelay).toBe(BigInt(SHARED_MUTABLE_DELAY))

  //   const isInstalled_Mod = await ecdsaAuthenticatorContract.methods
  //     .is_installed(obsidionAccount.getAddress())
  //     .simulate()
  //   console.log("isInstalled_Mod: ", isInstalled_Mod)
  //   // expect(isInstalled_Mod).toBe(true)

  //   const currentDelay_Mod = await ecdsaAuthenticatorContract.methods
  //     .get_current_pubkey_index_delay(obsidionAccount.getAddress())
  //     .simulate()
  //   console.log("currentDelay_Mod: ", currentDelay_Mod)
  //   // expect(currentDelay_Mod).toBe(BigInt(SHARED_MUTABLE_DELAY))

  //   const public_keys = await ecdsaAuthenticatorContract.methods
  //     .view_public_keys(obsidionAccount.getAddress())
  //     .simulate()

  //   console.log("public_keys: ", public_keys)

  //   const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
  //   console.log("contractMetadata: ", contractMetadata)
  //   if (
  //     contractMetadata.contractInstance &&
  //     contractMetadata.contractInstance.originalContractClassId
  //   ) {
  //     const contractClassMetadata = await pxe.getContractClassMetadata(
  //       contractMetadata.contractInstance.originalContractClassId,
  //     )

  //     console.log(
  //       "contractClassMetadata: ",
  //       contractClassMetadata.isContractClassPubliclyRegistered,
  //     )
  //     expect(contractClassMetadata.isContractClassPubliclyRegistered).toBe(true)
  //   }

  //   console.log("isContractPubliclyDeployed: ", contractMetadata.isContractPubliclyDeployed)
  //   expect(contractMetadata.isContractPubliclyDeployed).toBe(false)

  //   console.log("isContractInitialized: ", contractMetadata.isContractInitialized)
  //   // expect(contractMetadata.isContractInitialized).toBe(false)
  //   expect(contractMetadata.isContractInitialized).toBe(true)
  // })

  // it("should fail to re-initialize the obsidion account", async () => {
  //   console.log("try re-initializing the obsidion account..")
  //   await expect(
  //     obsidionAccountContract.methods
  //       .constructor_no_email(ecdsaAuthenticatorContract.address, padDeploymentArgs([Fr.ZERO]))
  //       .send({ fee: { paymentMethod: feePaymentMethod } })
  //       .wait(),
  //   ).rejects.toThrow("Invalid tx: Existing nullifier")
  // })

  it("deploy an obsidion account with extra func interactions", async () => {
    // create a new ecdsa auth witness provider
    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    // create a new secret key
    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())
    console.log("SALT: ", ACCOUNT_ADDRESS_SALT.toString())

    const computedAddress = await obsidionAccountService.precomputeAccountAddress(
      pxe,
      secretKey,
      ACCOUNT_ADDRESS_SALT,
      ecdsaAuthWitnessProvider,
    )
    console.log("computedAddress: ", computedAddress.toString())

    votingContract = (
      await EasyPrivateVotingContract.deploy(deployer, deployer.getAddress())
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract

    const voteCall = votingContract.methods.cast_vote(computedAddress)

    const voteBefore = await votingContract.methods.get_vote(computedAddress).simulate()
    console.log("voteBefore: ", voteBefore)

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
        salt: ACCOUNT_ADDRESS_SALT,
        feeOps: { fpcAddress: await getSponsoredFPCAddress() },
        extraFuncInteractions: [voteCall],
      },
    )
    await txHash
    await txPromise
    obsidionAccount = obsidionAccountWallet

    const voteAfter = await votingContract.methods.get_vote(obsidionAccount.getAddress()).simulate()
    console.log("voteAfter: ", voteAfter)

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after initialization: ", contractMetadata)
    expect(contractMetadata.isContractPubliclyDeployed).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(true)
  })

  it("should be able to deploy the obsidion account publicly", async () => {
    let contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata before: ", contractMetadata)

    if (contractMetadata.contractInstance) {
      const classMetadata = await pxe.getContractClassMetadata(
        contractMetadata.contractInstance.originalContractClassId,
      )
      console.log("classMetadata: ", classMetadata)

      // If the class is not publicly registered, we need to register it before.
      // Otherwise, you can't find contract nullifier during instance deployment
      if (!classMetadata.isContractClassPubliclyRegistered) {
        console.log("registering class")
        const funcInteraction = await registerContractClass(
          obsidionAccount,
          ObsidionAccount2ContractArtifact,
        )
        await funcInteraction.send({ fee: { paymentMethod: feePaymentMethod } }).wait()
      }

      const deployFuncInteraction = await deployInstance(
        obsidionAccount,
        contractMetadata.contractInstance,
      )

      await deployFuncInteraction.send({ fee: { paymentMethod: feePaymentMethod } }).wait()

      contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
      console.log("contractMetadata after: ", contractMetadata)
      expect(contractMetadata.isContractPubliclyDeployed).toBe(true)
    }
  })

  it("rotate", async () => {
    // If you rotate key before publicly-deloying the account, ur account is locked.
    // account.rotate() should be called after public deployment, as it touches shared mutable state, i.e. authenticator_enabled

    const prevPubkey = await new Ecdsa().computePublicKey(ecdsaSigningKey)
    const prevPubKeys = {
      x: Array.from(new Uint8Array(prevPubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(prevPubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    console.log("prevPubKeys: ", prevPubKeys)

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    const pubkey = await new Ecdsa().computePublicKey(ecdsaSigningKey)
    const pubkeyBufferX = Array.from(new Uint8Array(pubkey.subarray(0, 32)))
    const pubkeyBufferY = Array.from(new Uint8Array(pubkey.subarray(32, 64)))

    const newPubKeys = {
      x: Array.from(new Uint8Array(pubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(pubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    obsidionAccountContract = await ObsidionAccount2Contract.at(
      obsidionAccount.getAddress(),
      obsidionAccount,
    )

    const tx = await obsidionAccountContract.methods
      .rotate(ecdsaAuthenticatorContract.address, pubkeyBufferX, pubkeyBufferY)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()
    console.log("tx: ", tx)

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    const fetchedNewPubKeys = await ecdsaAuthenticatorContract
      .withWallet(obsidionAccount)
      .methods.view_public_keys(obsidionAccount.getAddress())
      .simulate()
    console.log("fetchedNewPubKeys: ", fetchedNewPubKeys)

    expect(arePubkeysEqual(fetchedNewPubKeys, newPubKeys)).toBe(true)
    expect(arePubkeysEqual(prevPubKeys, fetchedNewPubKeys)).toBe(false)

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    obsidionAccount = await obsidionAccountService.getObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
      ACCOUNT_ADDRESS_SALT,
      {
        completeAddress: obsidionAccount.getCompleteAddress(),
      },
    )
  })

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

    expect(arePubkeysEqual(zeroPubKeys, expectedZeroPubKeys)).toBe(true)
  })

  /// TODO: what about not calling constructor forever...? there is no need lol
  /// also, wonder what happens if u dont call constructor but set skipInitialization to false.

  it("simulate public calls", async () => {
    const logger = createLogger("sim_pub")

    const paymentMethod = await getSponsoredFeePaymentMethod(pxe)

    const {
      contract,
      instance: bananaCoinInstance,
      artifact: bananaCoinArtifact,
    } = await deployToken(obsidionAccount, BigInt(10e18), logger, "Banana", "BAN", 18, pxe)
    const bananaCoin = contract
    console.log("deployed banana coin x")

    const bananaInstance = await TokenContract.at(bananaCoin.address, obsidionAccount)

    await bananaInstance.methods
      .mint_to_public(obsidionAccount.getAddress(), MONEY)
      .send({ fee: { paymentMethod } })
      .wait()

    const args = [obsidionAccount.getAddress().toField()]
    const functionSignature = "balance_of_public((Field))"

    // wait 3 seconds
    await new Promise((resolve) => setTimeout(resolve, 3000))

    const result = await simulatePublicCall(
      obsidionAccount,
      TokenContractArtifact,
      functionSignature,
      bananaCoin.address,
      args,
    )

    console.log("result: ", BigInt(result.toString()))
    expect(BigInt(result.toString())).toBe(BigInt(MONEY))
  })

    expect(arePubkeysEqual(expectedZeroPubKeys, zeroPubKeys)).toBe(true)
  })

  // TODO: rotate with auth mod service.

  it.skip("install different authenticator", async () => {
    // await obsidionAccount.installAuthenticator()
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
    await obsidionAccount.installAuthenticator(ecdsaAuthWitnessProvider)

    // process 1 block to make sure the change is reflected
    // await sendEmptyTxs(deployer, pxe, 3)

    const signingPubKeys = await ecdsaAuthenticatorContract
      .withWallet(obsidionAccount)
      .methods.view_public_keys(obsidionAccount.getAddress())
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
