/**
 * The one module that calls the Card Vault contract. A change of the Vault ABI touches this file
 * only. It takes a `VaultChain` port: `walletVaultChain.ts` builds the real one over the wallet
 * session (PXE, passkey signer), and a test builds a recording one.
 *
 * ABI (lead's contract, 2026-12-14 update):
 *   constructor(auth_key_hash, recovery_hash, controller_salt, card_salt, caps)
 *   request_withdrawal(amount, nonce)      request_card(card_hash)     add_card_direct(card_hash)
 *   set_caps(per_txn, per_day)             set_controller(new_controller)
 *   set_signer_registry(registry)          recover(new_controller, recovery_secret)
 *   request_exit(amount)                   complete_exit(exit_index, amount)
 *
 * Timing: a request that the Card System co-signs (withdrawal, card) is valid for `REQUEST_WINDOW`.
 * A direct change (caps, controller, card, registry, recovery) applies `USER_CHANGE_DELAY` after
 * its anchor time plus `REQUEST_WINDOW`. Exit `i` pays out at `anchor + REQUEST_WINDOW + EXIT_DELAY`.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { VaultSecrets } from "./derivations"

export const REQUEST_WINDOW_SECONDS = 180
export const USER_CHANGE_DELAY_SECONDS = 6 * 3600
/** Proposed value in `parameters.md`; the Vault contract holds the real one. */
export const EXIT_DELAY_SECONDS = 25 * 3600

export type VaultMethod =
  | "request_withdrawal"
  | "request_card"
  | "add_card_direct"
  | "set_caps"
  | "set_controller"
  | "set_signer_registry"
  | "recover"
  | "request_exit"
  | "complete_exit"

export type VaultArg = bigint | string | Fr

export interface VaultCaps {
  perTxn: bigint
  perDay: bigint
}

/** What the real chain adapter provides. Every call is one L2 transaction from the user's account. */
export interface VaultChain {
  /** L2 time of the node's latest block, in seconds. */
  l2Time(): Promise<number>
  /** Deploys the Vault with its private constructor, from the user's account. */
  deployVault(args: {
    salt: Fr
    authKeyHash: Fr
    recoveryHash: Fr
    controllerSalt: Fr
    cardSalt: Fr
    caps: VaultCaps
    /** The Vault's secret key: the PXE must hold it to see the Vault's own notes. */
    secretKey: Fr
  }): Promise<{ address: string; txHash: string }>
  /** One private call on a deployed Vault. */
  callVault(vault: string, method: VaultMethod, args: VaultArg[]): Promise<{ txHash: string }>
  /** Transfers `amount` of the account's token balance to the Vault in one L2 transaction. */
  transferToVault(vault: string, amount: bigint): Promise<{ txHash: string }>
}

export interface SentCall {
  txHash: string
  /** L2 time at which the change applies, or the request expires. */
  effectiveAt: number
}

export function createCardVaultClient(chain: VaultChain) {
  /** `effectiveAt` is computed from the node's clock before the send, so it is a lower bound. */
  async function send(
    vault: string,
    method: VaultMethod,
    args: VaultArg[],
    delay: number,
  ): Promise<SentCall> {
    const start = await chain.l2Time()
    const { txHash } = await chain.callVault(vault, method, args)
    return { txHash, effectiveAt: start + REQUEST_WINDOW_SECONDS + delay }
  }
  const direct = (vault: string, method: VaultMethod, args: VaultArg[]) =>
    send(vault, method, args, USER_CHANGE_DELAY_SECONDS)
  const request = (vault: string, method: VaultMethod, args: VaultArg[]) =>
    send(vault, method, args, 0)

  return {
    deploy: (secrets: VaultSecrets, caps: VaultCaps) =>
      chain.deployVault({
        salt: secrets.vaultSalt,
        authKeyHash: secrets.authKey.hash,
        recoveryHash: secrets.recoveryHash,
        controllerSalt: secrets.controllerSalt,
        cardSalt: secrets.cardSalt,
        caps,
        secretKey: secrets.vaultSecret,
      }),
    fund: (vault: string, amount: bigint) => {
      if (amount <= 0n) throw new WalletError("card.badAmount", "Fund amount must be positive")
      return chain.transferToVault(vault, amount)
    },
    requestWithdrawal: (vault: string, amount: bigint, nonce: Fr) =>
      request(vault, "request_withdrawal", [amount, nonce]),
    requestCard: (vault: string, cardHash: string) => request(vault, "request_card", [cardHash]),
    addCardDirect: (vault: string, cardHash: string) =>
      direct(vault, "add_card_direct", [cardHash]),
    setCaps: (vault: string, caps: VaultCaps) =>
      direct(vault, "set_caps", [caps.perTxn, caps.perDay]),
    setController: (vault: string, controller: string) =>
      direct(vault, "set_controller", [controller]),
    setSignerRegistry: (vault: string, registry: string) =>
      direct(vault, "set_signer_registry", [registry]),
    recover: (vault: string, newController: string, recoverySecret: Fr) =>
      direct(vault, "recover", [newController, recoverySecret]),
    /** The exit pays out at `effectiveAt + EXIT_DELAY`. */
    async requestExit(vault: string, amount: bigint) {
      const sent = await request(vault, "request_exit", [amount])
      return { ...sent, payoutAt: sent.effectiveAt + EXIT_DELAY_SECONDS }
    },
    completeExit: (vault: string, exitIndex: number, amount: bigint) =>
      chain.callVault(vault, "complete_exit", [BigInt(exitIndex), amount]),
  }
}
export type CardVaultClient = ReturnType<typeof createCardVaultClient>
