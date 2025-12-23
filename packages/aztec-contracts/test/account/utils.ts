import { DeployOptions, toSendOptions } from "@aztec/aztec.js/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  DepositContract,
  EcdsaK256AuthenticatorService,
  EcdsaK256ModuleContract,
  ObsidionAccountContract,
} from "../../src"
import {
  ObsidionAccountContractClass,
  ObsidionAccountWithSecretKey,
  ObsidionAuthenticatorInterface,
  ObsidionWallet,
} from "../../src/obsidion/index.js"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { BaseAccount, Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/foundation/fields"
import { mergeExecutionPayloads } from "@aztec/entrypoints/payload"
import { expect } from "vitest"

export async function deployEcdsaAuthenticatorContract(
  ecdsaK256Service: EcdsaK256AuthenticatorService,
  deployOptions: DeployOptions,
) {
  const contract = await ecdsaK256Service.deployModule(deployOptions)
  if (!contract) {
    throw new Error("Failed to deploy ECDSA K256 module")
  }
  return contract
}

export async function createAuthenticator(ecdsaK256Service: EcdsaK256AuthenticatorService) {
  const authenticator = await ecdsaK256Service.createAuthenticator("0", "")
  if (!authenticator) {
    throw new Error("Failed to create authenticator")
  }
  return authenticator
}

export async function deployAccountWithFeePayload(
  wallet: ObsidionWallet,
  account: BaseAccount,
  ecdsaAuthWitnessProvider: ObsidionAuthenticatorInterface,
  secretKey: Fr,
  salt: Salt,
  feePaymentMethod: SponsoredFeePaymentMethod,
) {
  // Use getDeployPayloadPromise to explicitly deploy the account
  const contractClass = await ObsidionAccountContractClass.create(
    ecdsaAuthWitnessProvider,
    secretKey,
  )
  const deployPayload = await wallet.getDeployPayloadPromise(secretKey, salt, contractClass)

  if (!deployPayload) throw new Error("Deploy payload is undefined")
  console.log(
    "Deploy payload calls:",
    deployPayload.calls.map((c) => c.name),
  )

  const feeExecutionPayload = feePaymentMethod ? await feePaymentMethod.getExecutionPayload() : null

  const finalPayload = feeExecutionPayload
    ? mergeExecutionPayloads([feeExecutionPayload, deployPayload])
    : deployPayload

  const txHash = await wallet.sendTx(
    finalPayload,
    await toSendOptions({
      from: account.getAddress(),
      fee: { paymentMethod: feePaymentMethod },
    }),
  )
  console.log("Deploy tx hash:", txHash.toString())

  // Wait a bit for the transaction to be mined
  await new Promise((resolve) => setTimeout(resolve, 2000))

  // Verify account is now deployed
  const contractInstance = await wallet.node.getContract(account.getAddress())
  expect(contractInstance).toBeDefined()
  console.log("Account deployed!")
}

export async function deployDepositContract(
  obsidionWallet: ObsidionWallet,
  from: AztecAddress,
  feePaymentMethod: SponsoredFeePaymentMethod,
): Promise<DepositContract> {
  const pre_artifact = await import(
    "../../src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

  const depositContract = (
    await DepositContract.deploy(obsidionWallet, artifact)
      .send({
        from,
        fee: { paymentMethod: feePaymentMethod },
      })
      .wait()
  ).contract

  return depositContract
}

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
export async function arePubkeysEqual(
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

export async function getObsidionAccountContract(
  obsidionWallet: ObsidionWallet,
  obsidionAccount: ObsidionAccountWithSecretKey,
  contractService: ContractService,
): Promise<ObsidionAccountContract> {
  const obsidionAccountArtifact = await contractService.getArtifactForContract(
    DEFAULT_CONTRACTS.obsidionAccount,
  )
  const obsidionAccountContract = await ObsidionAccountContract.at(
    obsidionAccount.getAddress(),
    obsidionAccountArtifact,
    obsidionWallet,
  )

  return obsidionAccountContract
}
