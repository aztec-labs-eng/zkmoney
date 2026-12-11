// `VaultChain` over the Aztec Vault contract. A typed stub: the Vault's Noir contract is written in parallel,
// so no ABI is available to bind. Each method names the contract call it will make. Until then each throws.
import { WalletError } from "@obsidion/core/errors"
import type {
  DeployVault,
  VaultChain,
  VaultPolicy,
  VaultView,
  WithdrawCosignature,
} from "./vaultChain"

const pending = (call: string): never => {
  throw new WalletError(
    "card.chainFailed",
    `AztecVaultChain: ${call} waits for the Vault contract ABI`,
  )
}

export class AztecVaultChain implements VaultChain {
  /** The address follows from the Vault's deployment instance: class id, salt and constructor args hash. */
  async addressOf(_secret: string): Promise<string> {
    return pending("address derivation")
  }

  /** Deploys the Vault with `constructor(controller, recovery_key, per_txn_cap, per_day_cap, ...config)`. */
  async deploy(_v: DeployVault): Promise<{ address: string }> {
    return pending("Vault.constructor")
  }

  /** Reads the Vault's private notes with the keys the secret gives: config, policy[i], card[h], credit, ... */
  async read(_secret: string): Promise<VaultView | undefined> {
    return pending("read Vault notes")
  }

  /** A private Oxide token transfer from the account to the Vault address (the wallet's existing transfer). */
  async deposit(_address: string, _amount: bigint): Promise<void> {
    return pending("token.transfer to the Vault")
  }

  /** `Vault.set_policy(per_txn_cap, per_day_cap, locked, signer_registry)` */
  async setPolicy(_address: string, _policy: VaultPolicy): Promise<void> {
    return pending("Vault.set_policy")
  }

  /** `Vault.add_card(card_hash, retire_hash)` */
  async addCard(_address: string, _cardHash: bigint, _retireHash: bigint): Promise<void> {
    return pending("Vault.add_card")
  }

  /** `Vault.withdraw_fast(amount, recipient, nonce, expires_at, cosig)` */
  async withdrawFast(
    _address: string,
    _w: { amount: bigint; recipient: string; cosignature: WithdrawCosignature },
  ): Promise<void> {
    return pending("Vault.withdraw_fast")
  }

  /** `Vault.request_withdrawal(amount)`, then `Vault.complete_withdrawal(n, recipient)` after 42 days. */
  async requestWithdrawal(_address: string, _amount: bigint): Promise<void> {
    return pending("Vault.request_withdrawal")
  }

  /** `Vault.repay_shortfall(amount)` */
  async repayShortfall(_address: string, _amount: bigint): Promise<void> {
    return pending("Vault.repay_shortfall")
  }

  /** `Vault.set_controller(new_controller)`, sent from the old address while an old passkey works. */
  async setController(_address: string, _newController: string): Promise<void> {
    return pending("Vault.set_controller")
  }

  /** `Vault.recover_control(new_controller, nonce, signature)`, which anyone sends. */
  async recoverControl(
    _address: string,
    _r: { newController: string; nonce: bigint; signature: { s: Buffer; e: Buffer } },
  ): Promise<void> {
    return pending("Vault.recover_control")
  }
}
