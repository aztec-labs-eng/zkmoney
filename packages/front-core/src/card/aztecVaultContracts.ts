// `VaultContracts` over aztec.js, for the Vault contract of the Card System. The wallet supplies what only it
// has: the PXE key registration of a Vault's secret, and the token sends that take the Oxide pool's two-pass
// enclave flow (the wallet's `buildTeeOperation`, reused as is, not copied).
//
// The Vault artifact is `contracts/target/vault-Vault.json` of the Card System repo (about 7 MB). The wallet
// loads it with `loadContractArtifact` at first use. A pinned copy under `contracts/pinned/` is the next step.
import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  Contract,
  type ContractFunctionInteraction,
  DeployMethod,
} from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Fr } from "@aztec-labs/aztec.js/fields"
import type { Wallet } from "@aztec-labs/aztec.js/wallet"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { AztecAddress as Address } from "@aztec-labs/stdlib/aztec-address"
import type { VaultContracts, VaultMethod, VaultViewMethod } from "./aztecVaultChain"
import type { VaultKeys } from "./vaultChain"

export interface AztecVaultEnv {
  wallet: Wallet
  /** The cardholder's account: the Vault's controller. */
  from: AztecAddress
  artifact: ContractArtifact
  /** Registers the Vault's keys (from its secret) and its instance in the PXE, before a deploy or a read. */
  registerVault(
    secret: Fr,
    instance: Awaited<ReturnType<typeof getContractInstanceFromInstantiationParams>>,
  ): Promise<void>
  /** Sends a call that moves tokens through the two-pass enclave flow, with the Vault in scope. */
  sendTokenMoving(interaction: ContractFunctionInteraction, vault: AztecAddress): Promise<void>
  /** A plain private token transfer from the account to `vault`, in base units. */
  transfer(vault: AztecAddress, baseUnits: bigint): Promise<void>
  /** The token balance of `vault` as the PXE sees it, in base units. */
  balanceOf(vault: AztecAddress): Promise<bigint>
  isDeployed(address: AztecAddress): Promise<boolean>
}

/** The ABI takes an address as a struct and the `[u8;32]` halves as arrays: pass them as aztec.js likes. */
function abiArg(v: unknown): unknown {
  return typeof v === "string" && v.startsWith("0x") && v.length > 20
    ? Address.fromStringUnsafe(v)
    : v
}

export function aztecVaultContracts(env: AztecVaultEnv): VaultContracts {
  const secretOf = (keys: VaultKeys) => new Fr(BigInt(keys.secret))

  async function instanceOf(keys: VaultKeys, constructorArgs: unknown[]) {
    const { publicKeys } = await deriveKeys(secretOf(keys))
    return getContractInstanceFromInstantiationParams(env.artifact, {
      constructorArgs: constructorArgs.map(abiArg),
      salt: Fr.ZERO,
      publicKeys,
      deployer: Address.ZERO,
    })
  }

  const contractAt = (address: string) =>
    Contract.at(Address.fromStringUnsafe(address), env.artifact, env.wallet)

  return {
    async addressOf(keys, args) {
      return (await instanceOf(keys, args)).address.toString()
    },
    async deploy(keys, args) {
      const instance = await instanceOf(keys, args)
      await env.registerVault(secretOf(keys), instance)
      const { publicKeys } = await deriveKeys(secretOf(keys))
      const deploy = DeployMethod.create(
        env.wallet,
        {
          artifact: env.artifact,
          postDeployCtor: (i, w) => Contract.at(i.address, env.artifact, w),
          args: args.map(abiArg),
        },
        { salt: Fr.ZERO, publicKeys, universalDeploy: true },
      )
      await deploy.send({ from: env.from })
      return instance.address.toString()
    },
    isDeployed: (address) => env.isDeployed(Address.fromStringUnsafe(address)),
    async send(address, method: VaultMethod, args, { movesTokens }) {
      const vault = Address.fromStringUnsafe(address)
      const interaction = contractAt(address).methods[method](...args.map(abiArg))
      if (movesTokens) await env.sendTokenMoving(interaction, vault)
      else await interaction.send({ from: env.from, additionalScopes: [vault] })
    },
    async view(address, _keys, method: VaultViewMethod, args) {
      const { result } = await contractAt(address)
        .methods[method](...args.map(abiArg))
        .simulate({
          from: env.from,
          additionalScopes: [Address.fromStringUnsafe(address)],
        })
      return result
    },
    tokenBalance: (address) => env.balanceOf(Address.fromStringUnsafe(address)),
    transferToVault: (address, baseUnits) =>
      env.transfer(Address.fromStringUnsafe(address), baseUnits),
  }
}
