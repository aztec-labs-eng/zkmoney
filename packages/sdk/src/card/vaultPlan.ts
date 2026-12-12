import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import type { CardKeys } from "./cardKeys.js"

/** The values that every Vault of one program shares: constructor arguments, and part of each address. */
export interface CardProgramValues {
  /** The Oxide token the Vault holds. */
  token: string
  settlementAccount: string
  registry: string
  /** Base units of the token. */
  rateCap: bigint
  /** Seconds. */
  userChangeDelay: bigint
  /** Seconds. */
  exitDelay: bigint
  /** Base units of the token. */
  perTxnCap: bigint
  perDayCap: bigint
}

/** What the wallet needs to deploy, find and register one Vault. Holds secret keys: keep it local. */
export interface VaultPlan {
  keys: CardKeys
  /** The account that sends the deploy transaction and becomes the Vault's first controller. */
  account: string
  program: CardProgramValues
  instance: ContractInstanceWithAddress
  address: string
  /** The twelve constructor arguments, in order, as 0x-hex fields. */
  constructorArgs: string[]
  /** The privacy keys of the Vault, in the shape of the Card System's `serializeKeys`. */
  privacyKeys: Record<string, string>
}

const field = (v: bigint | string | AztecAddress | Fr): Fr =>
  v instanceof Fr ? v : v instanceof AztecAddress ? v.toField() : typeof v === "string" ? Fr.fromHexString(v) : new Fr(v)

/**
 * The Vault of `keys`: its constructor arguments, its instance and its address. The same keys
 * and program always give the same address, whichever account asks, so a new device or a new account
 * recomputes it and then looks for it on chain. The deployment is universal. Before the deploy
 * transaction only the wallet knows the instance preimage (the public keys and the salt come from the
 * master secret), so no other account can run the constructor first. The Card System gets the instance
 * at registration, after the deploy.
 */
export async function planVault(args: {
  artifact: ContractArtifact
  keys: CardKeys
  account: string
  program: CardProgramValues
}): Promise<VaultPlan> {
  const { artifact, keys, account, program } = args
  const constructorArgs = [
    field(program.token),
    field(program.settlementAccount),
    field(program.registry),
    field(program.rateCap),
    field(program.userChangeDelay),
    field(program.exitDelay),
    keys.recoveryPk.x,
    keys.recoveryPk.y,
    keys.apiPk.x,
    keys.apiPk.y,
    field(program.perTxnCap),
    field(program.perDayCap),
  ]
  const derived = await deriveKeys(keys.vaultSecretKey)
  const instance = await getContractInstanceFromInstantiationParams(artifact, {
    constructorArgs,
    salt: keys.salt,
    publicKeys: derived.publicKeys,
    // Universal deployment: the address depends on the master secret and the program values only.
    deployer: AztecAddress.ZERO,
  })
  return {
    keys,
    account,
    program,
    instance,
    address: instance.address.toString(),
    constructorArgs: constructorArgs.map((f) => f.toString()),
    privacyKeys: {
      nhsk: derived.masterNullifierHidingSecretKey.toString(),
      ivsk: derived.masterIncomingViewingSecretKey.toString(),
      ovsk: derived.masterOutgoingViewingSecretKey.toString(),
      tsk: derived.masterTaggingSecretKey.toString(),
      msgpk: derived.masterMessageSigningPublicKey.toString(),
      fbpk: derived.masterFallbackPublicKey.toString(),
    },
  }
}

/** The body of `POST /v1/vaults`. The Card System recomputes the address from `instance` and `constructorArgs`. */
export function registrationBody(plan: VaultPlan) {
  return {
    vault: plan.address,
    account: plan.account,
    instance: JSON.parse(jsonStringify(plan.instance)) as unknown,
    constructorArgs: plan.constructorArgs,
    keys: plan.privacyKeys,
    apiPk: { x: plan.keys.apiPk.x.toString(), y: plan.keys.apiPk.y.toString() },
  }
}
