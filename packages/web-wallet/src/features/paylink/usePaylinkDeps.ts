import { useEffect, useMemo, useState } from "react"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWithdrawals } from "../withdraw/useWithdrawals"
import { linkEscrowInitHash, linkVoucherUses, type PaylinkExitDeps } from "./paylinkExit"
import type { SponsoredPaylinkDeps } from "./sponsoredPaylink"
import type { PaymentLink } from "./types"

/**
 * Everything a sponsored paylink call needs, or undefined until all contexts are live —
 * `rollupAddress` hydrates one node call after the wallet, so the gate covers both.
 */
export function usePaylinkDeps(): SponsoredPaylinkDeps | undefined {
  const { obsidionWallet, rollupAddress } = useAztecContext()
  const { obsidionAccount } = useAccountContext()
  const { tokenService, teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()
  return useMemo(
    () =>
      obsidionWallet &&
      obsidionAccount &&
      tokenService &&
      teeSigner &&
      contractService &&
      rollupAddress
        ? {
            wallet: obsidionWallet,
            account: obsidionAccount,
            tokenService,
            contractService,
            teeSigner,
            rollupAddress,
          }
        : undefined,
    [obsidionWallet, obsidionAccount, tokenService, teeSigner, contractService, rollupAddress],
  )
}

/**
 * What a bearer cash-out needs: the PXE-backed wallet, the contracts, and the enclave co-signer —
 * no account, since the whole point is a holder who has none. Undefined until the enclave connects.
 */
export function useLinkExitDeps(): PaylinkExitDeps | undefined {
  const { obsidionWallet } = useAztecContext()
  const { teeSigner } = useAssetContext()
  const { contractService } = useContractServiceContext()
  return useMemo(
    () =>
      obsidionWallet && teeSigner && contractService
        ? { wallet: obsidionWallet, contractService, teeSigner }
        : undefined,
    [obsidionWallet, teeSigner, contractService],
  )
}

/**
 * Deadline on the whole answer, the enclave connect the read waits for included. The page holds its
 * buttons until this settles, so it must settle.
 */
const VOUCHER_ANSWER_MS = 12_000

/**
 * Whether this link can be cashed out to Ethereum, answered by the chain: an unclaimed direct link
 * whose escrow still holds a voucher. `uses` is undefined while the read is in flight and 0 when
 * the link carries none, so the caller can hold the choice back rather than offer one that fails.
 * The email flavor is excluded — its exit is not a sponsored shape yet.
 */
export function useLinkVoucher(
  link: PaymentLink | null | undefined,
  /** `enabled: false` holds the read (answer stays unknown) — for a caller that has another PXE
   *  registration of the same escrow in flight. */
  { enabled = true }: { enabled?: boolean } = {},
): {
  uses: number | undefined
  deps: PaylinkExitDeps | undefined
} {
  const deps = useLinkExitDeps()
  const [uses, setUses] = useState<number>()
  const eligible = !!link && link.status === "unclaimed" && link.flavor === "direct"
  const fragment = link?.fragment
  useEffect(() => {
    // The previous link's answer says nothing about this one, and the fragment can change under a
    // mounted route: holding it would offer a cash-out the new link cannot pay for, or hide one it
    // can. Back to "no answer yet" until this link's own read settles.
    setUses(undefined)
    if (!eligible || !enabled || !deps || !fragment) return
    let stale = false
    // A failed read is not the same as a missing voucher, but offering a cash-out that cannot be
    // paid for is worse than withholding one: both settle on 0.
    void linkVoucherUses(deps, fragment)
      .catch((e: unknown) => {
        console.warn("paylink voucher read failed; offering no cash-out", e)
        return 0
      })
      .then((n) => !stale && setUses(n))
    return () => {
      stale = true
    }
  }, [eligible, enabled, deps, fragment])
  // The enclave may never connect (a degraded manifest), and the read cannot start without it.
  useEffect(() => {
    if (!eligible || !enabled) return
    const timer = setTimeout(() => setUses((n) => n ?? 0), VOUCHER_ANSWER_MS)
    return () => clearTimeout(timer)
  }, [eligible, enabled, fragment])
  return { uses: eligible ? uses : 0, deps }
}

/**
 * This browser's own cash-out of this link, if it made one. A spent escrow reads as claimed on
 * chain, so without this the holder who just withdrew would be told someone else took the money.
 * Mounting also resumes the chain watcher, so a reopened link keeps advancing its withdrawal.
 *
 * A `failed` record is not one: the cash-out throws only pre-mine, so the escrow still holds the
 * funds and the link can be cashed out again. Reporting it would tell the holder they withdrew and
 * take away the retry, with the money still sitting there.
 */
export function useLinkWithdrawal(
  link: PaymentLink | null | undefined,
): WithdrawalRecord | undefined {
  const { records } = useWithdrawals()
  const fragment = link?.fragment
  const initHash = useMemo(() => {
    if (!fragment) return undefined
    try {
      return linkEscrowInitHash(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  return useMemo(
    () =>
      initHash
        ? records.find((r) => r.paylinkInitHash === initHash && r.phase !== "failed")
        : undefined,
    [records, initHash],
  )
}
