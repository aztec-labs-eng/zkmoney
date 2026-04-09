/**
 * registerDeposit — Shared "register an awaiting-funds deposit" helper.
 *
 * Both the manual-transfer flow (user shares the QR / address with any
 * external wallet) and the EIP-681 deeplink flow (Coinbase Wallet etc.)
 * end up needing to do the same two things:
 *   1. Write an `awaiting_funds` DepositRecord so the gateway poller will
 *      promote it to `detecting` once the on-chain Transfer is observed.
 *   2. Kick DepositTrackingService.track() so /deposit-status is polled.
 *
 * Lives in the deposits module (not WalletConnectContext) because neither
 * path uses a WalletConnect session — they just hand off a stealth address
 * and wait for on-chain detection. The only reason this sat inside
 * WalletConnectContext historically was proximity to the WC `sendDeposit`
 * path; that coupling is accidental, not essential.
 */

import type { Address, Hash } from "viem"

import { TARGET_CHAIN } from "../../wallet/config"
import { DepositStore } from "./DepositStore"
import { DepositTrackingService } from "./DepositTrackingService"

/**
 * Placeholder L1 tx hash written when no real one is known yet (EIP-681
 * and manual-transfer paths). The real funding hash gets backfilled on
 * the first successful gateway poll via `fundingTxHash`.
 */
const PLACEHOLDER_HASH =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as Hash

export interface RegisterDepositOptions {
  /** Token symbol — defaults to "USDC". */
  tokenSymbol?: string
  /** Wallet display name for the history bubble. */
  walletName?: string
  /** Wallet icon URL (optional). */
  walletImageUrl?: string
  /**
   * L1 sender address if known — backfilled by the gateway from the
   * on-chain Transfer event otherwise.
   */
  walletAddress?: string
  /**
   * User-hint amount. The authoritative value is gateway-reported
   * `fundingAmount` once the Transfer is observed, since the user can
   * edit the amount inside their wallet before signing.
   */
  amount?: string
}

/**
 * Register a new `awaiting_funds` DepositRecord and start polling the
 * gateway's /deposit-status endpoint. The record is filtered out of the
 * WalletHistory / Activity UIs until the gateway observes a Transfer to
 * the stealth address and promotes it to `detecting`.
 *
 * Idempotent at the tracker level — calling this twice for the same
 * address is a no-op past the first call (the existing record's phase
 * is preserved and the poll loop is not double-started).
 */
export async function registerAwaitingFundsDeposit(
  stealthAddress: Address,
  opts: RegisterDepositOptions = {},
): Promise<void> {
  const store = DepositStore.get()
  const tracker = DepositTrackingService.get()
  const tokenSymbol = opts.tokenSymbol ?? "USDC"
  const amount = opts.amount ?? ""

  await store.upsert(
    stealthAddress,
    { phase: "awaiting_funds" },
    {
      l1TxHash: PLACEHOLDER_HASH,
      l1ChainId: TARGET_CHAIN.id,
      amount,
      tokenSymbol,
      startTime: Date.now(),
      walletName: opts.walletName ?? "External Wallet",
      walletAddress: opts.walletAddress ?? "",
      walletImageUrl: opts.walletImageUrl,
    },
  )

  void tracker.track(stealthAddress, {
    l1TxHash: PLACEHOLDER_HASH,
    l1ChainId: TARGET_CHAIN.id,
    amount,
    tokenSymbol,
  })
}
