import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/foundation/fields"
import { TxStatus } from "@aztec/aztec.js/tx"
import { AztecNode, createAztecNodeClient } from "@aztec/aztec.js/node"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { AuthWitness, computeAuthWitMessageHash } from "@aztec/aztec.js/authorization"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { getInitialTestAccountsData } from "@aztec/accounts/testing"
import { Ecdsa } from "@aztec/foundation/crypto"

import {
  EcdsaKAuthenticator,
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
} from "../../src/obsidion"
import { ContractService, DEFAULT_CONTRACTS } from "../../src/services/contractService"
import {
  EcdsaK256ModuleContract,
  TokenContract,
  DepositContract,
  ObsidionAccountContract,
} from "../../src/artifacts/index.js"
import {
  SANDBOX_URL,
  TIMEOUT,
  deployToken,
  getContractService,
  getTokenArtifact,
  profile,
  shouldProfile,
} from "../../test/utils/index.js"
import { PXE } from "@aztec/pxe/server"
import { TestWallet } from "@aztec/test-wallet/server"
import { ObsidionWallet } from "../../src/obsidion/ObsidionWallet.js"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { getSponsoredFeePaymentMethod, padDeploymentArgs } from "../../src"

// pnpm test test/account/lazy.test.ts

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

let obsidionWallet: ObsidionWallet
let obsidionAccount: ObsidionAccountWithSecretKey

let secretKey: Fr
let salt: Salt
let ecdsaSigningKey: Buffer
let secondEcdsaSigningKey: Buffer
let secondNewPubKeys: { x: bigint[]; y: bigint[] }

beforeAll(async () => {
  node = createAztecNodeClient(SANDBOX_URL)

  obsidionWallet = await ObsidionWallet.create(node)
  const accountData = (await getInitialTestAccountsData())[0]
  const prefundedAccount = await obsidionWallet.createSchnorrAccount(
    accountData.secret,
    accountData.salt,
  )

  deployer = await prefundedAccount.getAccount()

  console.log("deployer address: ", deployer.getAddress().toString())

  contractService = await getContractService(obsidionWallet)

  pxe = obsidionWallet.pxe

  const deployerContractMetadata = await pxe.getContractMetadata(prefundedAccount.address)
  console.log("deployerContractMetadata: ", deployerContractMetadata)

  // const pre_artifact = await import(
  //   "../src/artifacts/target/ecdsa-k256/ecdsa_k256_authenticator-EcdsaK256Module.json"
  // )
  // @ts-ignore
  const pre_artifact = await import(
    "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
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
  console.log("contractMetadata for ecdsa authenticator contract: ", contractMetadata)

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

    feePaymentMethod = await getSponsoredFeePaymentMethod(pxe)

    const contractMetadata = await pxe.getContractMetadata(obsidionAccount.getAddress())
    console.log("contractMetadata after creation: ", contractMetadata)
    expect(contractMetadata.isContractPublished).toBe(false)
    expect(contractMetadata.isContractInitialized).toBe(false)
  })

  it("enable a new authenticator", async () => {
    // deploy another ecdsa authenticator contract

    const pre_artifact = await import(
      "../../contracts/authenticators/ecdsa-k256/target/ecdsa_k256_authenticator-EcdsaK256Module.json"
    )
    const ecdsaAuthenticatorArtifact = loadContractArtifact(
      pre_artifact as unknown as NoirCompiledContract,
    )
    secondEcdsaAuthenticatorContract = (
      await EcdsaK256ModuleContract.deploy(obsidionWallet, ecdsaAuthenticatorArtifact)
        .send({
          from: deployer.getAddress(),
          skipInstancePublication: false,
        })
        .wait()
    ).contract

    // create a new ecdsa auth witness provider
    const prevPubkey = await new Ecdsa().computePublicKey(ecdsaSigningKey)
    const prevPubKeys = {
      x: Array.from(new Uint8Array(prevPubkey.subarray(0, 32))).map((x) => BigInt(x)),
      y: Array.from(new Uint8Array(prevPubkey.subarray(32, 64))).map((x) => BigInt(x)),
    }

    console.log("prevPubKeys: ", prevPubKeys)

    ecdsaSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()

    // 1.enable authenticator on account
    // 2. install on a new ecdsa authenticator contract
    const obsidionAccountArtifact = await contractService.getArtifactForContract(
      DEFAULT_CONTRACTS.obsidionAccount,
    )
    const obsidionAccountContract = await ObsidionAccountContract.at(
      obsidionAccount.getAddress(),
      obsidionAccountArtifact,
      obsidionWallet,
    )

    const options = {
      from: obsidionAccount.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    }
    const enableAuthenticatorCall = obsidionAccountContract.methods.enable_authenticator(
      secondEcdsaAuthenticatorContract.address,
    )

    // if (shouldProfile()) await profile(enableAuthenticatorCall, options)

    const enableAuthenticatorTx = await enableAuthenticatorCall.send(options).wait()
    console.log("enableAuthenticatorTx: ", enableAuthenticatorTx!.txHash.toString())
    expect(enableAuthenticatorTx.status).toBe(TxStatus.SUCCESS)

    const pubkeys = await new Ecdsa().computePublicKey(ecdsaSigningKey)
    const x = Array.from(new Uint8Array(pubkeys.subarray(0, 32))).map((x) => BigInt(x))
    const y = Array.from(new Uint8Array(pubkeys.subarray(32, 64))).map((x) => BigInt(x))

    const installParams = padDeploymentArgs([
      ...x.map((x) => new Fr(x)),
      ...y.map((x) => new Fr(x)),
      new Fr(1),
    ])

    console.log("pubkey index: ", installParams[64].toString())
    const installCall = secondEcdsaAuthenticatorContract.methods.install(installParams)

    // if (shouldProfile()) await profile(installCall, options)

    const installTx = await installCall.send(options).wait()
    console.log("installTx: ", installTx!.txHash.toString())
    expect(installTx.status).toBe(TxStatus.SUCCESS)

    const isAuthenticatorEnabled = await obsidionAccountContract.methods
      .is_authenticator_enabled(secondEcdsaAuthenticatorContract.address)
      .simulate(options)
    console.log("isAuthenticatorEnabled: ", isAuthenticatorEnabled)
    expect(isAuthenticatorEnabled).toBe(true)

    expect(await arePubkeysEqual(secondEcdsaAuthenticatorContract, obsidionAccount, { x, y })).toBe(
      true,
    )

    secondEcdsaAuthWitnessProvider = new EcdsaKAuthenticator(
      secondEcdsaAuthenticatorContract.address,
      ecdsaSigningKey,
    )

    await obsidionAccount.switchAuthenticator(secondEcdsaAuthWitnessProvider)
    console.log("obsidionAccount address: ", obsidionAccount.getAddress().toString())
  })

  //   it("public class", async () => {
  //     const obsidionAccountArtifact = await contractService.getArtifactForContract(
  //       DEFAULT_CONTRACTS.obsidionAccount,
  //     )
  //     const publicClass = await ObsidionAccountContract.deploy(
  //       obsidionWallet,
  //       obsidionAccountArtifact,
  //     )
  //       .send({
  //         from: deployer.getAddress(),
  //         skipClassPublication: false,
  //         skipInstancePublication: true,
  //       })
  //       .wait()
  //     console.log("publicClass: ", publicClass)
  //   })

  it("public class", async () => {
    // should deploy publicly deploy obsidionAccount.
    console.log("deploying account contract...")

    const deployPayload = await obsidionWallet.getDeployPayloadPromise(
      obsidionAccount,
      await ObsidionAccountContractClass.create(ecdsaAuthWitnessProvider, secretKey),
    )

    const tx = await obsidionWallet.sendTx(deployPayload, {
      from: deployer.getAddress(),
    })

    expect(tx.hash).toBeDefined()

    console.log("account contract deployed ✅")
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

  it("transact with private authwit", async () => {
    console.log("transacting with private authwit...")
    const pre_artifact = await import(
      "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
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

  // 1. enable a new authenticator ( non lazy )
  // 2. enable a new ecdsa signing key
  // 3. transact with non-lazy key
  // 4. transact with authwit and non-lazy key.
  // 5. disable one of the authenticator ( where public deployment needed )
  // 6. disable one of the signing keys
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
    .get_pubkey_note(obsidionAccount.getAddress(), 1n)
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

/*

new authenticator + new signing key: non-lazy

new authenticator + existing signing key: non-lazy

first authenticator + new signing key: non-lazy

first authenticator + existing signing key: lazy


address should be known to check if mod addr and pubkeys are valid... otherwise...

address to salt.. or secret key to salt map?

i should stop thinking lazy == account not deployed. 

*/
