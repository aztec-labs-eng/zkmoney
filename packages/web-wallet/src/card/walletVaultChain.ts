/**
 * `VaultChain` over the wallet session: the account's passkey signer, the page's PXE and node.
 * The Vault artifact loads on demand, so the card code adds nothing to the page until the card tab
 * opens. Funding uses the wallet's own sponsored token send, the same rail as a payment.
 */
import { WalletError } from "@obsidion/core/errors"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract, type SendInteractionOptions } from "@aztec-labs/aztec.js/contracts"
import type { ContractArtifact } from "@aztec-labs/stdlib/abi"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { ObsidionAccount, ObsidionWallet } from "@obsidion/sdk"
import type { VaultArg, VaultChain, VaultMethod } from "./vaultClient"

export interface WalletVaultChainDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  /** The compiled Vault contract. */
  loadArtifact(): Promise<ContractArtifact>
  /** The fee options the wallet's rail gives a Vault call. */
  sendOptions(): Promise<Omit<SendInteractionOptions, "from">>
  /** L2 time of the latest block, in seconds. */
  l2Time(): Promise<number>
  /** The wallet's sponsored token transfer to an address, by raw amount. */
  sendTokens(to: AztecAddress, rawAmount: bigint): Promise<{ txHash: string }>
}

export function createWalletVaultChain(deps: WalletVaultChainDeps): VaultChain {
  const { wallet, account } = deps
  const from = account.getAddress()
  return {
    l2Time: deps.l2Time,
    async deployVault(args) {
      const artifact = await deps.loadArtifact()
      const { publicKeys } = await deriveKeys(args.secretKey)
      const deploy = Contract.deploy(
        wallet,
        artifact,
        [
          args.authKeyHash,
          args.recoveryHash,
          args.controllerSalt,
          args.cardSalt,
          { per_txn: args.caps.perTxn, per_day: args.caps.perDay },
        ],
        undefined,
        { salt: args.salt, publicKeys, deployer: from },
      )
      // The private constructor needs the Vault's keys in the PXE before it runs.
      const instance = await deploy.getInstance()
      await wallet.registerContract(instance, artifact, args.secretKey)
      const { contract, receipt } = await deploy.send({ ...(await deps.sendOptions()), from })
      return { address: contract.address.toString(), txHash: receipt.txHash.toString() }
    },
    async callVault(vault: string, method: VaultMethod, args: VaultArg[]) {
      const artifact = await deps.loadArtifact()
      const contract = Contract.at(AztecAddress.fromStringUnsafe(vault), artifact, wallet)
      const fn = contract.methods[method]
      if (!fn)
        throw new WalletError("card.notReady", `The Vault contract has no function ${method}`)
      const { receipt } = await fn(...args).send({ ...(await deps.sendOptions()), from })
      return { txHash: receipt.txHash.toString() }
    },
    transferToVault: (vault, amount) =>
      deps.sendTokens(AztecAddress.fromStringUnsafe(vault), amount),
  }
}
