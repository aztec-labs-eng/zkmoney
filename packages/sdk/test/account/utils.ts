import { DeployOptions, toSendOptions } from "@aztec/aztec.js/contracts"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  DepositContract,
  EcdsaK256ModuleContract,
  ObsidionAccountContract,
} from "../../src"
import { ObsidionAccount } from "@obsidion/sdk"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { loadContractArtifact } from "@aztec/stdlib/abi"
import { NoirCompiledContract } from "@aztec/stdlib/noir"
import { Account, Salt } from "@aztec/aztec.js/account"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { Fr } from "@aztec/aztec.js/fields"
import { ObsidionWallet } from "../../src/obsidion/_ObsidionWallet.js"
import { mergeExecutionPayloads } from "@aztec/stdlib/tx"
import { expect } from "vitest"
import { EcdsaK256AuthenticatorService } from "../../src/services/modules/auth"
import { EcdsaKAuthenticator } from "../../src/obsidion/authenticators"

export async function deployEcdsaAuthenticatorContract(
  ecdsaK256Service: EcdsaK256AuthenticatorService,
  deployOptions?: DeployOptions,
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

/**
 * Create an authenticator with a specific contract address.
 * Useful for testing enable_module flow when switching to a new module contract.
 */
export function createAuthenticatorWithAddress(moduleAddress: AztecAddress) {
  const authKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  return new EcdsaKAuthenticator(moduleAddress, authKey)
}

export async function deployAccountWithFeePayload(
  wallet: ObsidionWallet,
  account: Account,
  secretKey: Fr,
  salt: Salt,
  feePaymentMethod: SponsoredFeePaymentMethod,
) {
  const deployPayload = await wallet.getDeployPayloadPromise(secretKey)

  if (!deployPayload) {
    return
  }
  console.log(
    "Deploy payload calls:",
    deployPayload.calls.map((c: any) => c.name),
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
): Promise<DepositContract> {
  const pre_artifact = await import(
    "../../../contracts/src/artifacts/target/deposit/deposit_contract-Deposit.json"
  )
  const artifact = loadContractArtifact(pre_artifact as unknown as NoirCompiledContract)

  const result = await DepositContract.deploy(obsidionWallet, artifact).send({ from })
  const depositContract = (result as any).contract ?? result

  return depositContract as DepositContract
}

/**
 * Compares two public keys by their x and y coordinates.
 * @param pubkey1 - The first public key with x and y as arrays of 32 BigInts.
 * @param pubkey2 - The second public key with x and y as arrays of 32 BigInts.
 * @returns boolean - Returns true if both public keys are equal, otherwise false.
 */
export async function arePubkeysEqual(
  authenticatorContract: EcdsaK256ModuleContract,
  obsidionAccount: ObsidionAccount,
  pubkey1: { x: bigint[]; y: bigint[] },
): Promise<boolean> {
  const pubkey2 = await authenticatorContract.methods
    .get_pubkey_note(obsidionAccount.getAddress(), 1n)
    .simulate({ from: obsidionAccount.getAddress() })

  if (pubkey1.x.length !== 32 || pubkey1.y.length !== 32) {
    throw new Error("pubkey1 has invalid length")
  }

  if (pubkey2.result.x.length !== 32 || pubkey2.result.y.length !== 32) {
    throw new Error("pubkey2 has invalid length")
  }

  for (let i = 0; i < 32; i++) {
    if (pubkey1.x[i] !== pubkey2.result.x[i] || pubkey1.y[i] !== pubkey2.result.y[i]) {
      return false
    }
  }

  return true
}

export async function getObsidionAccountContract(
  obsidionWallet: ObsidionWallet,
  obsidionAccount: ObsidionAccount,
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
