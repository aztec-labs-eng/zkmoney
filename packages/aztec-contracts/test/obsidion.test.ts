import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { TxStatus } from "@aztec/aztec.js/tx"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { BaseAccount } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Ecdsa } from "@aztec/foundation/crypto"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
// import {
//   simulatePublicCall,
//   ContractService,
//   ObsidionAccountService,
//   EcdsaKAuthenticator,
//   ObsidionAccount,
//   ObsidionAccountContractClass,
//   ObsidionAccountWithSecretKey,
//   ObsidionAuthenticatorInterface,
//   EcdsaK256ModuleContract,
//   sendEmptyTxs,
//   TokenContract,
//   DepositContract,
// } from "../src/index.js"
import {
  // simulatePublicCall,
  // ContractService,
  // ObsidionAccountService,
  EcdsaKAuthenticator,
  ObsidionAccount,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
  // EcdsaK256ModuleContract,
  // sendEmptyTxs,
  // TokenContract,
  // DepositContract,
} from "../src/obsidion"
import { ContractService } from "../src/services/contractService"
import { ObsidionAccountService } from "../src/services/ObsidionAccountService.js"
import { EcdsaK256ModuleContract, TokenContract, DepositContract } from "../src/artifacts/index.js"
import { sendEmptyTxs } from "../src/utils/helper.js"
import { simulatePublicCall } from "../src/utils/simulatePublic.js"
import {
  SANDBOX_URL,
  TIMEOUT,
  deployToken,
  getContractService,
  profile,
  shouldProfile,
  SHARED_MUTABLE_DELAY_BLOCKS,
  getSponsoredFeePaymentMethod,
} from "./utils/index.js"
import { PXE } from "@aztec/pxe/server"
import { TestWallet } from "@aztec/test-wallet/server"
import { AztecWallet } from "../src/wallet.js"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"

// pnpm test test/obsidion.test.ts

let pxe: PXE
let node: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployerWallet: TestWallet
let deployer: BaseAccount
let tokenContract: TokenContract

let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let secondEcdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface
let secondEcdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionWallet: AztecWallet
let obsidionAccount: ObsidionAccountWithSecretKey
let obsidionAccountService: ObsidionAccountService

let secretKey: Fr
let salt: Fr
let ecdsaSigningKey: Buffer
let secondEcdsaSigningKey: Buffer
let secondNewPubKeys: { x: bigint[]; y: bigint[] }

beforeAll(async () => {
  node = createAztecNodeClient(SANDBOX_URL)

  obsidionWallet = await AztecWallet.create(node)
  const accountData = (await getInitialTestAccountsData())[0]
  const prefundedAccount = await obsidionWallet.createSchnorrAccount(
    accountData.secret,
    accountData.salt,
  )

  deployer = await prefundedAccount.getAccount()

  console.log("deployer address: ", deployer.getAddress().toString())

  pxe = obsidionWallet.pxe

  const deployerContractMetadata = await pxe.getContractMetadata(prefundedAccount.address)
  console.log("deployerContractMetadata: ", deployerContractMetadata)

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  contractService = getContractService(pxe, node)

  const pre_artifact = await import(
    "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

  console.log("deploying ecdsa authenticator contract...")
  // deploy Validators
  ecdsaAuthenticatorContract = (
    await EcdsaK256ModuleContract.deploy(obsidionWallet, artifact)
      .send({
        from: deployer.getAddress(),
        skipInstancePublication: false,
      })
      .wait()
  ).contract

  const contractMetadata = await pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
  console.log(
    "isContractPublished for ecdsa authenticator contract: ",
    contractMetadata.isContractPublished,
  )

  console.log("ecdsaAuthenticator: ", ecdsaAuthenticatorContract.address.toString())
}, TIMEOUT)

describe("E2E obsidion account setup", () => {
  it("lazy-deploy obsidion account", async () => {
    // create a new ecdsa auth witness provider
    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    // salt = hash( authmod + signing pubkeys )
    salt = await ecdsaAuthWitnessProvider.getSalt()

    // create a new secret key
    secretKey = Fr.random()
    console.log("secretKey: ", secretKey.toString())

    obsidionAccount = await obsidionWallet.createObsidionAccount(
      secretKey,
      ecdsaAuthWitnessProvider,
      { salt },
    )

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after creation: ", contractMetadata)
    expect(contractMetadata.isContractPublished).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(false)
  })

  it("transact with token", async () => {
    console.log("obsidionAccount.getAddress(): ", obsidionAccount.getAddress().toString())
    const { contract: _tokenContract } = await deployToken(
      obsidionWallet,
      obsidionAccount.getAddress(),
      BigInt(10e18),
      undefined,
      "Token",
      "TKN",
      18n,
      {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    tokenContract = _tokenContract as TokenContract

    const balanceBefore = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceBefore: ", balanceBefore)

    const method = tokenContract
      .withWallet(obsidionWallet)
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

    if (shouldProfile())
      await profile(method, {
        from: obsidionAccount.getAddress(),
        fee: { paymentMethod: feePaymentMethod },
      })

    const tx = await method
      .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(BigInt(10e18) - BigInt(1e18))
  })

  it.skip("transact with private authwit", async () => {
    console.log("transacting with private authwit...")
    const pre_artifact = await import(
      "../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    console.log("pre_artifact obtained")
    const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
    console.log("artifact: ", artifact.name)

    const depositContract = (
      await DepositContract.deploy(obsidionWallet, artifact)
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait()
    ).contract

    console.log("depositContract: ", depositContract.address.toString())

    const obsidion_balance = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("obsidion_balance: ", obsidion_balance)

    const nonce = Fr.random()
    const depositCall = depositContract
      .withWallet(obsidionWallet)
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
      from: obsidionAccount.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
      authWitnesses: [new AuthWitness(requestHash, [])],
    }

    if (shouldProfile()) await profile(depositCall, options)

    const tx = await depositCall.send(options).wait()
    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionWallet)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate({ from: obsidionAccount.getAddress() })
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(obsidion_balance - BigInt(1e18))
  })

  it.skip("fail to replay the above authwit tx", async () => {})

  // it("simulate public calls", async () => {
  //   await tokenContract.methods
  //     .mint_to_public(obsidionAccount.getAddress(), 10e18)
  //     .send({ from: obsidionAccount.getAddress(), fee: { paymentMethod: feePaymentMethod } })
  //     .wait()

  //   const args = [obsidionAccount.getAddress().toField()]
  //   const functionSignature = "balance_of_public((Field))"

  //   const artifact = await contractService.getArtifactForContract("USDC")
  //   const result = await simulatePublicCall(
  //     obsidionAccount,
  //     artifact,
  //     functionSignature,
  //     tokenContract.address,
  //     args,
  //   )

  //   console.log("result: ", BigInt(result.toString()))
  //   expect(BigInt(result.toString())).toBe(BigInt(10e18))
  // })

  it.skip("should fail to transact with not-yet-installed authenticator", async () => {
    console.log("try transacting with not-yet-installed authenticator..")

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      ecdsaAuthWitnessProvider,
    )

    obsidionAccount = new ObsidionAccountWithSecretKey(
      obsidionWallet,
      new ObsidionAccount(
        ecdsaAuthWitnessProvider,
        obsidionAccount.getCompleteAddress(),
        await node.getNodeInfo(),
      ),
      secretKey,
      node,
      await obsidionAccountContractClass.getContractArtifact(),
      salt,
    )

    await expect(
      tokenContract
        .withWallet(obsidionWallet)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )
        .send({
          from: obsidionAccount.getAddress(),
          fee: { paymentMethod: feePaymentMethod },
        })
        .wait(),
    ).rejects.toThrow("Assertion failed: authenticator not installed 'is_enabled'")

    obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
      salt,
      {
        completeAddress: obsidionAccount.getCompleteAddress(),
      },
    )
  })

  // it("successfully rotate the keys of the current authenticator", async () => {
  //   const prevPubkey = await new Ecdsa().computePublicKey(ecdsaSigningKey)
  //   const prevPubKeys = {
  //     x: Array.from(new Uint8Array(prevPubkey.subarray(0, 32))).map((x) => BigInt(x)),
  //     y: Array.from(new Uint8Array(prevPubkey.subarray(32, 64))).map((x) => BigInt(x)),
  //   }

  //   console.log("prevPubKeys: ", prevPubKeys)

  //   ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  //   ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
  //     ecdsaAuthenticatorContract.address,
  //     ecdsaSigningKey,
  //   )

  //   await obsidionAccount.rotateKey(ecdsaAuthWitnessProvider, {
  //     from: obsidionAccount.getAddress(),
  //     fee: { paymentMethod: feePaymentMethod },
  //   })

  //   await sendEmptyTxs(obsidionWallet, deployer, pxe, node, SHARED_MUTABLE_DELAY_BLOCKS)

  //   expect(await isAuthenticatorInstalled(ecdsaAuthenticatorContract, obsidionAccount)).toBe(true)

  //   const pubkey = await ecdsaAuthWitnessProvider.getPubkeys()
  //   const newPubKeys = {
  //     x: Array.from(new Uint8Array(pubkey.subarray(0, 32))).map((x) => BigInt(x)),
  //     y: Array.from(new Uint8Array(pubkey.subarray(32, 64))).map((x) => BigInt(x)),
  //   }

  //   expect(await arePubkeysEqual(ecdsaAuthenticatorContract, obsidionAccount, newPubKeys)).toBe(
  //     true,
  //   )
  //   expect(await arePubkeysEqual(ecdsaAuthenticatorContract, obsidionAccount, prevPubKeys)).toBe(
  //     false,
  //   )

  //   obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
  //     secretKey,
  //     ecdsaAuthWitnessProvider,
  //     salt,
  //     {
  //       completeAddress: obsidionAccount.getCompleteAddress(),
  //     },
  //   )

  //   const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
  //   console.log("contractMetadata after rotation: ", contractMetadata)
  //   expect(contractMetadata.isContractPublished).toBe(true)
  //   expect(contractMetadata.isContractInitialized).toBe(false)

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
  // })

  // it("successfully install a second authenticator", async () => {
  //   const pre_artifact = await import(
  //     "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
  //   )
  //   const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

  //   secondEcdsaAuthenticatorContract = (
  //     await EcdsaK256ModuleContract.deploy(obsidionWallet, artifact)
  //       .send({
  //         from: deployer.getAddress(),
  //         fee: { paymentMethod: feePaymentMethod },
  //         skipInstancePublication: false,
  //       })
  //       .wait()
  //   ).contract

  //   secondEcdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

  //   const pubkey = await new Ecdsa().computePublicKey(secondEcdsaSigningKey)

  //   secondNewPubKeys = {
  //     x: Array.from(new Uint8Array(pubkey.subarray(0, 32))).map((x) => BigInt(x)),
  //     y: Array.from(new Uint8Array(pubkey.subarray(32, 64))).map((x) => BigInt(x)),
  //   }

  //   secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
  //     secondEcdsaAuthenticatorContract.address,
  //     secondEcdsaSigningKey,
  //   )

  //   const installTxRequest = await obsidionAccount.installAuthenticator(
  //     secondEcdsaAuthWitnessProvider,
  //     true, // switchToAuthenticator
  //     {
  //       from: obsidionAccount.getAddress(),
  //       fee: { paymentMethod: feePaymentMethod },
  //     },
  //   )

  //   expect(installTxRequest?.status).toBe(TxStatus.SUCCESS)

  //   console.log("installTxRequest: ", installTxRequest)

  //   await sendEmptyTxs(obsidionWallet, deployer, pxe, node, SHARED_MUTABLE_DELAY_BLOCKS)

  //   expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
  //     true,
  //   )

  //   expect(
  //     await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, secondNewPubKeys),
  //   ).toBe(true)

  //   // transact with the second authenticator
  //   const transferTxRequest = await tokenContract.methods // .withWallet(obsidionAccount)
  //     .transfer_private_to_private(
  //       obsidionAccount.getAddress(),
  //       await AztecAddress.random(),
  //       1e18,
  //       0,
  //     )
  //     .send({
  //       from: obsidionAccount.getAddress(),
  //       fee: { paymentMethod: feePaymentMethod },
  //     })
  //     .wait()

  //   expect(transferTxRequest?.status).toBe(TxStatus.SUCCESS)
  //   console.log("transferTxRequest: ", transferTxRequest)
  // })

  // it("successfully uninstall the second authenticator", async () => {
  //   await obsidionAccount.uninstallAuthenticator({
  //     from: obsidionAccount.getAddress(),
  //     fee: { paymentMethod: feePaymentMethod },
  //   })

  //   await sendEmptyTxs(obsidionWallet, deployer, pxe, node, SHARED_MUTABLE_DELAY_BLOCKS)

  //   const expectedZeroPubKeys = {
  //     x: Array(32).fill(BigInt(0)),
  //     y: Array(32).fill(BigInt(0)),
  //   }

  //   expect(
  //     await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, expectedZeroPubKeys),
  //   ).toBe(true)

  //   expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
  //     false,
  //   )
  // })

  // it("successfully re-install the second authenticator", async () => {
  //   // have to use the first authenticator to reinstall the second authenticator
  //   obsidionAccount = await obsidionWallet.getObsidionAccountWallet(
  //     secretKey,
  //     ecdsaAuthWitnessProvider, // original authenticator
  //     salt,
  //     {
  //       completeAddress: obsidionAccount.getCompleteAddress(),
  //     },
  //   )

  //   secondEcdsaAuthWitnessProvider.rotate(secondEcdsaSigningKey)

  //   // re-install the second ecdsa authenticator
  //   const reinstallTxRequest = await obsidionAccount.reinstallAuthenticator(
  //     secondEcdsaAuthWitnessProvider,
  //     true,
  //     {
  //       from: obsidionAccount.getAddress(),
  //       fee: { paymentMethod: feePaymentMethod },
  //     },
  //   )

  //   expect(reinstallTxRequest?.status).toBe(TxStatus.SUCCESS)

  //   await sendEmptyTxs(obsidionWallet, deployer, pxe, node, SHARED_MUTABLE_DELAY_BLOCKS)

  //   expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
  //     true,
  //   )

  //   expect(
  //     await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, secondNewPubKeys),
  //   ).toBe(true)
  // })
})

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
async function arePubkeysEqual(
  authenticatorContract: EcdsaK256ModuleContract,
  obsidionAccount: ObsidionAccountWithSecretKey,
  pubkey1: { x: bigint[]; y: bigint[] },
): Promise<boolean> {
  const pubkey2 = await authenticatorContract.methods
    .view_public_keys(obsidionAccount.getAddress())
    .simulate({ from: obsidionAccount.getAddress() })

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

async function isAuthenticatorInstalled(
  authenticatorContract: EcdsaK256ModuleContract,
  obsidionAccount: ObsidionAccountWithSecretKey,
): Promise<boolean> {
  const isEnabled: boolean = (await obsidionAccount.isAuthenticatorEnabled()) as boolean
  const isInstalled: boolean = (await authenticatorContract.methods
    .is_installed(obsidionAccount.getAddress())
    .simulate({ from: obsidionAccount.getAddress() })) as boolean

  return isEnabled && isInstalled
}
