import { beforeAll, it, describe, expect } from "vitest"
import {
  Fr,
  PXE,
  createPXEClient,
  AccountWalletWithSecretKey,
  TxStatus,
  AztecNode,
  AztecAddress,
  AuthWitness,
  computeAuthWitMessageHash,
  SentTx,
  loadContractArtifact,
  NoirCompiledContract,
} from "@aztec/aztec.js"
import { getInitialTestAccountsWallets } from "@aztec/accounts/testing"
import { SANDBOX_URL, TIMEOUT } from "./constants.js"
import {
  EcdsaKAuthenticator,
  ObsidionAccount,
  ObsidionAccountContractClass,
  ObsidionAccountWalletWithKey,
  ObsidionAuthenticatorInterface,
} from "../src/obsidion/index.js"
import { EcdsaK256ModuleContract } from "../src/artifacts/index.js"
import { sendEmptyTx, sendEmptyTxs, SHARED_MUTABLE_DELAY } from "../src/utils/index.js"
import { Ecdsa } from "@aztec/foundation/crypto"
import {
  getSponsoredFeePaymentMethod,
  SponsoredFeePaymentMethod,
} from "../src/fee/sponsored_feepayment_method.js"
import { createAztecNode, deployToken } from "./helper.js"
import { simulatePublicCall } from "../src/utils/simulatePublic.js"
import { ContractService, ObsidionAccountService } from "../src/services/index.js"
// import {
//   TokenContract,
//   TokenContractArtifact,
// } from "@defi-wonderland/aztec-standards/current/artifacts/artifacts/Token.js"
import { TokenContract } from "../src/artifacts/Token.js"
import { DepositContract } from "../src/artifacts/Deposit.js"
import { profile } from "./utils/profiler.js"
import { shouldProfile } from "./utils/testFlags.js"

import dotenv from "dotenv"
dotenv.config()

// pnpm test test/obsidion.test.ts

let pxe: PXE
let aztecNode: AztecNode
let contractService: ContractService
let feePaymentMethod: SponsoredFeePaymentMethod
let deployer: AccountWalletWithSecretKey
let tokenContract: TokenContract

let ecdsaAuthenticatorContract: EcdsaK256ModuleContract
let secondEcdsaAuthenticatorContract: EcdsaK256ModuleContract
let ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface
let secondEcdsaAuthWitnessProvider: ObsidionAuthenticatorInterface

let obsidionAccount: ObsidionAccountWalletWithKey
let obsidionAccountService: ObsidionAccountService

let secretKey: Fr
let salt: Fr
let ecdsaSigningKey: Buffer
let secondEcdsaSigningKey: Buffer
let secondNewPubKeys: { x: bigint[]; y: bigint[] }

beforeAll(async () => {
  pxe = createPXEClient(SANDBOX_URL)
  aztecNode = await createAztecNode(SANDBOX_URL)

  deployer = (await getInitialTestAccountsWallets(pxe))[0]
  console.log("deployer address: ", deployer.getAddress().toString())

  feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

  const isLocalArtifact = process.env.USE_LOCAL_ARTIFACT === "true"

  contractService = ContractService.getInstance(
    aztecNode,
    pxe,
    "sandbox",
    isLocalArtifact
      ? {
          useHardcodedArtifact: true,
          useLocalArtifactForToken: true,
        }
      : undefined,
  )

  obsidionAccountService = new ObsidionAccountService(pxe, aztecNode)

  if (isLocalArtifact) {
    contractService.setContractAddress("obsidionDeployerFPC", deployer.getAddress())
  }

  const pre_artifact = await import(
    "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

  // deploy Validators
  ecdsaAuthenticatorContract = (
    await EcdsaK256ModuleContract.deploy(deployer, artifact)
      .send({ fee: { paymentMethod: feePaymentMethod }, skipPublicDeployment: false })
      .wait()
  ).contract

  const contractMetadata = await pxe.getContractMetadata(ecdsaAuthenticatorContract.address)
  console.log("isContractPubliclyDeployed: ", contractMetadata.isContractPubliclyDeployed)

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

    obsidionAccount = await obsidionAccountService.createObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
    )

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after creation: ", contractMetadata)
    expect(contractMetadata.isContractPubliclyDeployed).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(false)
  })

  it("transact with token", async () => {
    const { contract: _tokenContract } = await deployToken(
      obsidionAccount,
      BigInt(10e18),
      undefined,
      "Token",
      "TKN",
      18,
      pxe,
    )

    tokenContract = _tokenContract as TokenContract

    const balanceBefore = await tokenContract
      .withWallet(obsidionAccount)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate()
    console.log("balanceBefore: ", balanceBefore)

    const method = tokenContract
      .withWallet(obsidionAccount)
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )

    if (shouldProfile()) await profile(method, { fee: { paymentMethod: feePaymentMethod } })

    const tx = await method.send({ fee: { paymentMethod: feePaymentMethod } }).wait()

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionAccount)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(BigInt(10e18) - BigInt(1e18))
  })

  it("transact with private authwit", async () => {
    const pre_artifact = await import(
      "../src/artifacts/target/deposit/deposit_contract-Deposit.json"
    )
    const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
    const depositContract = (
      await DepositContract.deploy(deployer, artifact)
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait()
    ).contract
    console.log("depositContract: ", depositContract.address)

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

    const provenTx = await depositCall.prove(options)

    const tx = await provenTx.send().wait()
    console.log("tx: ", tx!.txHash.toString())

    expect(tx.status).toBe(TxStatus.SUCCESS)

    const balanceAfter = await tokenContract
      .withWallet(obsidionAccount)
      .methods.balance_of_private(obsidionAccount.getAddress())
      .simulate()
    console.log("balanceAfter: ", balanceAfter)

    expect(balanceAfter).toBe(obsidion_balance - BigInt(1e18))
  })

  it.skip("fail to replay the above authwit tx", async () => {})

  it("simulate public calls", async () => {
    await tokenContract.methods
      .mint_to_public(obsidionAccount.getAddress(), 10e18)
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()

    const args = [obsidionAccount.getAddress().toField()]
    const functionSignature = "balance_of_public((Field))"

    const pre_artifact = await import(
      "../src/artifacts/target/wonderland_token/token_contract-Token.json"
    )
    const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)
    const result = await simulatePublicCall(
      obsidionAccount,
      artifact,
      functionSignature,
      tokenContract.address,
      args,
    )

    console.log("result: ", BigInt(result.toString()))
    expect(BigInt(result.toString())).toBe(BigInt(10e18))
  })

  it("should fail to transact with not-yet-installed authenticator", async () => {
    console.log("try transacting with not-yet-installed authenticator..")

    const obsidionAccountContractClass = await ObsidionAccountContractClass.create(
      ecdsaAuthWitnessProvider,
    )

    obsidionAccount = new ObsidionAccountWalletWithKey(
      pxe,
      new ObsidionAccount(
        ecdsaAuthWitnessProvider,
        obsidionAccount.getCompleteAddress(),
        await pxe.getNodeInfo(),
      ),
      secretKey,
      aztecNode,
      await obsidionAccountContractClass.getContractArtifact(),
      salt,
    )

    await expect(
      tokenContract
        .withWallet(obsidionAccount)
        .methods.transfer_private_to_private(
          obsidionAccount.getAddress(),
          await AztecAddress.random(),
          1e18,
          0,
        )
        .send({ fee: { paymentMethod: feePaymentMethod } })
        .wait(),
    ).rejects.toThrow("Assertion failed: authenticator not installed 'is_enabled'")

    obsidionAccount = await obsidionAccountService.getObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
      salt,
      {
        completeAddress: obsidionAccount.getCompleteAddress(),
      },
    )
  })

  it("successfully rotate the keys of the current authenticator", async () => {
    const prevPubkey = await new Ecdsa().computePublicKey(ecdsaSigningKey)
    const prevPubKeys = {
      x: Array.from(new Uint8Array(prevPubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(prevPubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    console.log("prevPubKeys: ", prevPubKeys)

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    ecdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      ecdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    await obsidionAccount.rotateKey(ecdsaAuthWitnessProvider, {
      fee: { paymentMethod: feePaymentMethod },
    })

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    expect(await isAuthenticatorInstalled(ecdsaAuthenticatorContract, obsidionAccount)).toBe(true)

    const pubkey = await ecdsaAuthWitnessProvider.getPubkeys()
    const newPubKeys = {
      x: Array.from(new Uint8Array(pubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(pubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    expect(await arePubkeysEqual(ecdsaAuthenticatorContract, obsidionAccount, newPubKeys)).toBe(
      true,
    )
    expect(await arePubkeysEqual(ecdsaAuthenticatorContract, obsidionAccount, prevPubKeys)).toBe(
      false,
    )

    obsidionAccount = await obsidionAccountService.getObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider,
      salt,
      {
        completeAddress: obsidionAccount.getCompleteAddress(),
      },
    )

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after rotation: ", contractMetadata)
    expect(contractMetadata.isContractPubliclyDeployed).toBe(true)
    expect(contractMetadata.isContractInitialized).toBe(false)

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
  })

  it("successfully install a second authenticator", async () => {
    const pre_artifact = await import(
      "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
    )
    const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

    secondEcdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(deployer, artifact)
        .send({ fee: { paymentMethod: feePaymentMethod }, skipPublicDeployment: false })
        .wait()
    ).contract

    secondEcdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    const pubkey = await new Ecdsa().computePublicKey(secondEcdsaSigningKey)

    secondNewPubKeys = {
      x: Array.from(new Uint8Array(pubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(pubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      secondEcdsaAuthenticatorContract.address,
      secondEcdsaSigningKey,
    )

    const installTxRequest = await obsidionAccount.installAuthenticator(
      secondEcdsaAuthWitnessProvider,
      true, // switchToAuthenticator
      {
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(installTxRequest?.status).toBe(TxStatus.SUCCESS)

    console.log("installTxRequest: ", installTxRequest)

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
      true,
    )

    expect(
      await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, secondNewPubKeys),
    ).toBe(true)

    // transact with the second authenticator
    const transferTxRequest = await tokenContract
      .withWallet(obsidionAccount)
      .methods.transfer_private_to_private(
        obsidionAccount.getAddress(),
        await AztecAddress.random(),
        1e18,
        0,
      )
      .send({ fee: { paymentMethod: feePaymentMethod } })
      .wait()

    expect(transferTxRequest?.status).toBe(TxStatus.SUCCESS)
    console.log("transferTxRequest: ", transferTxRequest)
  })

  it("successfully uninstall the second authenticator", async () => {
    await obsidionAccount.uninstallAuthenticator({ fee: { paymentMethod: feePaymentMethod } })

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    const expectedZeroPubKeys = {
      x: Array(32).fill(BigInt(0)),
      y: Array(32).fill(BigInt(0)),
    }

    expect(
      await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, expectedZeroPubKeys),
    ).toBe(true)

    expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
      false,
    )
  })

  it("successfully re-install the second authenticator", async () => {
    // have to use the first authenticator to reinstall the second authenticator
    obsidionAccount = await obsidionAccountService.getObsidionAccountWallet(
      secretKey,
      ecdsaAuthWitnessProvider, // original authenticator
      salt,
      {
        completeAddress: obsidionAccount.getCompleteAddress(),
      },
    )

    secondEcdsaAuthWitnessProvider.rotate(secondEcdsaSigningKey)

    // re-install the second ecdsa authenticator
    const reinstallTxRequest = await obsidionAccount.reinstallAuthenticator(
      secondEcdsaAuthWitnessProvider,
      true,
      {
        fee: { paymentMethod: feePaymentMethod },
      },
    )

    expect(reinstallTxRequest?.status).toBe(TxStatus.SUCCESS)

    await sendEmptyTxs(deployer, pxe, SHARED_MUTABLE_DELAY)

    expect(await isAuthenticatorInstalled(secondEcdsaAuthenticatorContract, obsidionAccount)).toBe(
      true,
    )

    expect(
      await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, secondNewPubKeys),
    ).toBe(true)
  })
})

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
async function arePubkeysEqual(
  authenticatorContract: EcdsaK256ModuleContract,
  obsidionAccount: ObsidionAccountWalletWithKey,
  pubkey1: { x: bigint[]; y: bigint[] },
): Promise<boolean> {
  const pubkey2 = await authenticatorContract.methods
    .view_public_keys(obsidionAccount.getAddress())
    .simulate()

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
  obsidionAccount: ObsidionAccountWalletWithKey,
): Promise<boolean> {
  const isEnabled: boolean = (await obsidionAccount.isAuthenticatorEnabled()) as boolean
  const isInstalled: boolean = (await authenticatorContract.methods
    .is_installed(obsidionAccount.getAddress())
    .simulate()) as boolean

  return isEnabled && isInstalled
}
