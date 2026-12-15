/**
 * The one module that calls the Card Vault contract. A change of the Vault ABI touches this file
 * only. It takes a `VaultChain` port: `walletVaultChain.ts` builds the real one over the wallet
 * session (PXE, passkey signer), and a test builds a recording one.
 *
 * ABI (the lead's final Vault, 2026-12-15). `ci` is `controller_index`: the index of the current
 * entry in timed list 1, found by `VaultChain.controllerIndex` (the last entry whose
 * `effective_at` is before now). `rid` is a fresh random request id.
 *   constructor(auth_key_hash, recovery_hash, controller_salt, card_salt, caps{per_txn, per_day},
 *               token, batcher, signer_registry, delays{request_window, user_change, exit,
 *               auth_expiry, registry_min_age})
 *   request_withdrawal(rid, amount, ci)   request_card(rid, card_hash, ci)   add_card_direct(card_hash, ci)
 *   set_caps(caps, ci)    set_controller(new_controller, ci)    set_signer_registry(registry, ci)
 *   recover(new_controller, recovery_secret)
 *   request_exit(amount, ci)    complete_exit(exit_index, amount, close, ci)
 *
 * Timing: a request that the Card System co-signs (withdrawal, card) is valid for `request_window`.
 * A direct change (caps, controller, card, registry, recovery) applies `user_change` after its
 * anchor time plus `request_window`. Exit `i` pays out at `anchor + request_window + exit`.
 */
import { WalletError } from "@obsidion/core/errors"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { VaultSecrets } from "./derivations"

export interface VaultDelays {
  requestWindow: number
  userChange: number
  exit: number
  authExpiry: number
  registryMinAge: number
}

/** The defaults the lead's Vault is deployed with; the Card API's config can override them. */
export const DEFAULT_DELAYS: VaultDelays = {
  requestWindow: 180,
  userChange: 21_600,
  exit: 90_000,
  authExpiry: 3_024_000,
  registryMinAge: 1_209_600,
}
export const REQUEST_WINDOW_SECONDS = DEFAULT_DELAYS.requestWindow
export const USER_CHANGE_DELAY_SECONDS = DEFAULT_DELAYS.userChange
export const EXIT_DELAY_SECONDS = DEFAULT_DELAYS.exit

/** The contracts a Vault is bound to at deploy; the Card API's config names them. */
export interface VaultWiring {
  token: string
  batcher: string
  signerRegistry: string
  delays: VaultDelays
}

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

export type VaultArg = bigint | boolean | string | Fr | { per_txn: bigint; per_day: bigint }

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
    wiring: VaultWiring
    /** The Vault's secret key: the PXE must hold it to see the Vault's own notes. */
    secretKey: Fr
  }): Promise<{ address: string; txHash: string }>
  /**
   * `controller_index`: the index of the current entry in the Vault's timed list 1, the last entry
   * whose `effective_at` is before now (utility `list_count(1)` and `list_entry(1, i)`).
   */
  controllerIndex(vault: string): Promise<number>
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

export interface VaultClientOptions {
  /** A fresh random field: each user request needs its own request id. */
  randomField(): Fr
  /** The deploy wiring from the Card API's config. */
  wiring(): Promise<VaultWiring>
}

export function createCardVaultClient(chain: VaultChain, options: VaultClientOptions) {
  const delays = async () => (await options.wiring()).delays
  /** `effectiveAt` is computed from the node's clock before the send, so it is a lower bound. */
  async function send(
    vault: string,
    method: VaultMethod,
    args: (ci: number) => VaultArg[],
    delay: (d: VaultDelays) => number,
  ): Promise<SentCall> {
    const [start, d, ci] = await Promise.all([
      chain.l2Time(),
      delays(),
      chain.controllerIndex(vault),
    ])
    const { txHash } = await chain.callVault(vault, method, args(ci))
    return { txHash, effectiveAt: start + d.requestWindow + delay(d) }
  }
  const direct = (vault: string, method: VaultMethod, args: (ci: number) => VaultArg[]) =>
    send(vault, method, args, (d) => d.userChange)
  const request = (vault: string, method: VaultMethod, args: (ci: number) => VaultArg[]) =>
    send(vault, method, args, () => 0)
  const index = (ci: number) => BigInt(ci)

  return {
    l2Time: () => chain.l2Time(),
    wiring: options.wiring,
    async deploy(secrets: VaultSecrets, caps: VaultCaps) {
      return chain.deployVault({
        salt: secrets.vaultSalt,
        authKeyHash: secrets.authKey.hash,
        recoveryHash: secrets.recoveryHash,
        controllerSalt: secrets.controllerSalt,
        cardSalt: secrets.cardSalt,
        caps,
        wiring: await options.wiring(),
        secretKey: secrets.vaultSecret,
      })
    },
    fund: (vault: string, amount: bigint) => {
      if (amount <= 0n) throw new WalletError("card.badAmount", "Fund amount must be positive")
      return chain.transferToVault(vault, amount)
    },
    /** `requestId` is also the id the Card API reserves the amount under. */
    async requestWithdrawal(vault: string, amount: bigint) {
      const requestId = options.randomField()
      const sent = await request(vault, "request_withdrawal", (ci) => [
        requestId,
        amount,
        index(ci),
      ])
      return { ...sent, requestId }
    },
    requestCard: (vault: string, cardHash: string) =>
      request(vault, "request_card", (ci) => [options.randomField(), cardHash, index(ci)]),
    addCardDirect: (vault: string, cardHash: string) =>
      direct(vault, "add_card_direct", (ci) => [cardHash, index(ci)]),
    setCaps: (vault: string, caps: VaultCaps) =>
      direct(vault, "set_caps", (ci) => [
        { per_txn: caps.perTxn, per_day: caps.perDay },
        index(ci),
      ]),
    setController: (vault: string, controller: string) =>
      direct(vault, "set_controller", (ci) => [controller, index(ci)]),
    setSignerRegistry: (vault: string, registry: string) =>
      direct(vault, "set_signer_registry", (ci) => [registry, index(ci)]),
    /** No controller index: the recovery secret is the authority. */
    recover: (vault: string, newController: string, recoverySecret: Fr) =>
      direct(vault, "recover", () => [newController, recoverySecret]),
    /** The exit pays out at `effectiveAt + exit delay`. */
    async requestExit(vault: string, amount: bigint) {
      const sent = await request(vault, "request_exit", (ci) => [amount, index(ci)])
      return { ...sent, payoutAt: sent.effectiveAt + (await delays()).exit }
    },
    /** `close` ends the exit: the wallet always pays out the whole exit, so it closes it. */
    async completeExit(vault: string, exitIndex: number, amount: bigint, close = true) {
      const ci = await chain.controllerIndex(vault)
      return chain.callVault(vault, "complete_exit", [BigInt(exitIndex), amount, close, index(ci)])
    },
  }
}
export type CardVaultClient = ReturnType<typeof createCardVaultClient>
