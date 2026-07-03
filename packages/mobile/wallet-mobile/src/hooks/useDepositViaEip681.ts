/**
 * useDepositViaEip681 — Hand a deposit off to a wallet via an EIP-681
 * `ethereum:` URL. Used for wallets that don't speak WalletConnect v2
 * (notably Coinbase Wallet, which uses MWP and requires a Universal Link
 * callback we don't have).
 *
 * This lives outside WalletConnectContext because the EIP-681 path
 * deliberately doesn't use a WC session — the wallet is launched via
 * iOS's URL scheme and broadcasts through its own RPC. The hook only
 * reads the connected-wallet display info (name/icon) from WC state and
 * flips two reducer flags via `beginAwaitingSignature` / `markTxFailed`
 * so the existing confirm-send UI reflects the hand-off.
 *
 * There is NO callback to the dapp. The user signs in the wallet, the
 * wallet broadcasts, and we learn funds arrived purely by polling the
 * gateway's `/deposit-status/:addr` endpoint (driven by the gateway's
 * SweepPoller monitoring the stealth address balance on-chain).
 */

import { useCallback } from "react"
import { Linking } from "react-native"
import type { Address } from "viem"

import { asyncStorageAdapter } from "../platform"
import {
  DepositStorage,
  DepositTrackingService,
  registerAwaitingFundsDeposit,
} from "@obsidion/front-core"
import { useWalletConnect } from "../contexts/WalletConnectContext"
import {
  getL1TokenAddress,
  TARGET_CHAIN,
  TOKEN_DECIMALS,
} from "../wallet/config"
import { buildErc20TransferUri } from "../wallet/eip681"
import { WALLETS } from "../wallet/wallets"

export function useDepositViaEip681() {
  const {
    depositAddress,
    connectedWalletId,
    connectedWalletName,
    beginAwaitingSignature,
    markTxFailed,
  } = useWalletConnect()

  return useCallback(
    async (amount: string, recipientOverride?: Address): Promise<void> => {
      // Prefer an explicit recipient (the caller's authoritative one-time
      // address) over the reducer copy, which may have been nulled/overwritten
      // by a disconnect or a concurrent deposit flow since it was generated.
      const stealthAddress = (recipientOverride ?? depositAddress?.address) as Address | undefined
      if (!stealthAddress) throw new Error("No deposit address generated")
      const walletImageUrl = WALLETS.find((w) => w.id === connectedWalletId)?.image_url

      // Build the EIP-681 URI targeting the stealth address.
      const uri = buildErc20TransferUri({
        token: getL1TokenAddress(),
        chainId: TARGET_CHAIN.id,
        to: stealthAddress,
        amount,
        decimals: TOKEN_DECIMALS,
      })
      console.log("[EIP-681] URI:", uri)

      // Persist the deposit record at phase "awaiting_funds" — hidden from
      // WalletHistory / Activity UIs. The DepositTrackingService will poll
      // the gateway and promote the record to "detecting" once the gateway
      // captures the funding Transfer event (proving the user signed in
      // their wallet). If they reject, no funds arrive, no promotion, no
      // zombie row.
      //
      // amount is passed through as a hint for the UI, but the authoritative
      // value is the gateway-reported `fundingAmount` on first successful
      // poll — wallets like Coinbase let the user edit the amount before
      // signing, so the EIP-681 uint256 is not binding.
      await registerAwaitingFundsDeposit({
        stealthAddress,
        l1ChainId: TARGET_CHAIN.id,
        storage: DepositStorage.get(asyncStorageAdapter),
        tracker: DepositTrackingService.get(),
        opts: {
          tokenSymbol: "USDC",
          amount,
          walletName: connectedWalletName ?? "Coinbase",
          walletImageUrl,
        },
      })

      // Optimistic UI flag — we're handing off to the wallet now.
      beginAwaitingSignature(amount)

      // Hand off to the wallet via the system URL handler. iOS routes this
      // to whichever wallet claims `ethereum:`.
      const canOpen = await Linking.canOpenURL(uri)
      if (!canOpen) {
        markTxFailed("No wallet installed that can open ethereum: URLs")
        throw new Error("No EIP-681 handler installed")
      }
      await Linking.openURL(uri)

      // We don't await the user's signature — there's no callback. The
      // deposit tracker reflects the eventual result via DepositStorage
      // subscriptions once the gateway sees funds arrive.
    },
    [depositAddress, connectedWalletId, connectedWalletName, beginAwaitingSignature, markTxFailed],
  )
}
