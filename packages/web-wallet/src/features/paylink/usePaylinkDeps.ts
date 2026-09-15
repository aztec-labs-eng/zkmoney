import { useCallback, useEffect, useMemo, useState } from "react"
import {
  useAccountContext,
  useAssetContext,
  useAztecContext,
  useContractServiceContext,
  SEND_SUBMIT_TIMEOUT_MS,
  type WithdrawalRecord,
} from "@obsidion/front-core"
import { useWithdrawals } from "../withdraw/useWithdrawals"
import { linkWithdrawalIdentity, linkVoucherUses, type PaylinkExitDeps } from "./paylinkExit"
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
 * Deadline for checking withdrawal funding. A timeout is unknown, never an empty voucher.
 */
const VOUCHER_ANSWER_MS = 12_000

/**
 * Whether this link can be cashed out to Ethereum, answered by the chain: an unclaimed link
 * whose escrow still holds a voucher. `uses` is undefined while the read is in flight and 0 when
 * the link carries none, so the caller can hold the choice back rather than offer one that fails.
 */
export function useLinkVoucher(
  link: PaymentLink | null | undefined,
  /** `enabled: false` holds the read (answer stays unknown) — for a caller that has another PXE
   *  registration of the same escrow in flight. */
  { enabled = true }: { enabled?: boolean } = {},
): {
  uses: number | undefined
  deps: PaylinkExitDeps | undefined
  error: string | undefined
  retry: () => void
} {
  const deps = useLinkExitDeps()
  const { obsidionWallet } = useAztecContext()
  const { contractService } = useContractServiceContext()
  // Checking funding requires neither an account nor the signer used for the eventual burn.
  const readDeps = useMemo(
    () =>
      obsidionWallet && contractService ? { wallet: obsidionWallet, contractService } : undefined,
    [obsidionWallet, contractService],
  )
  const [uses, setUses] = useState<number>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const retry = useCallback(() => setAttempt((n) => n + 1), [])
  const eligible = !!link && link.status === "unclaimed"
  const fragment = link?.fragment
  useEffect(() => {
    setUses(undefined)
    setError(undefined)
    if (!eligible || !enabled || !fragment) return
    let stale = false
    const fail = () => {
      if (stale) return
      stale = true
      setError("We couldn't check Ethereum withdrawal availability. Please try again.")
    }
    // The deadline bounds the chain read, not the wallet boot that precedes it.
    if (!readDeps) return
    const timer = setTimeout(fail, VOUCHER_ANSWER_MS)
    void linkVoucherUses(readDeps, fragment).then(
      (n) => {
        if (stale) return
        clearTimeout(timer)
        setUses(n)
      },
      () => {
        clearTimeout(timer)
        fail()
      },
    )
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [eligible, enabled, readDeps, fragment, attempt])
  return { uses: eligible ? uses : 0, deps, error: eligible ? error : undefined, retry }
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
/**
 * A cash-out seeded before proving whose tab never came back. The sweep that would fail it skips
 * anything this young and only runs when something mounts, so a tab left open never revisits it.
 */
function isAbandonedSeed(r: WithdrawalRecord, now: number): boolean {
  return r.phase === "submitting" && !r.l2TxHash && now - r.startTime >= SEND_SUBMIT_TIMEOUT_MS
}

/** When the earliest still-live seed among these will read as abandoned, if any ever will. */
function nextCutoff(records: readonly WithdrawalRecord[], now: number): number | undefined {
  const due = records
    .filter((r) => r.phase === "submitting" && !r.l2TxHash)
    .map((r) => r.startTime + SEND_SUBMIT_TIMEOUT_MS - now)
    .filter((ms) => ms > 0)
  return due.length ? Math.min(...due) : undefined
}

export function useLinkWithdrawal(
  link: PaymentLink | null | undefined,
): WithdrawalRecord | undefined {
  const { records } = useWithdrawals()
  const fragment = link?.fragment
  const identity = useMemo(() => {
    if (!fragment) return undefined
    try {
      return linkWithdrawalIdentity(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  // The cutoff is a moment in time, and nothing else here changes when it passes. Without this the
  // visitor sits on "you already withdrew" for the rest of the page's life.
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const ms = nextCutoff(records, Date.now())
    if (ms === undefined) return
    const id = setTimeout(() => setTick((n) => n + 1), ms)
    return () => clearTimeout(id)
  }, [records])
  return useMemo(
    () =>
      identity
        ? records.find(
            (r) =>
              r.phase !== "failed" &&
              r.paylinkId === identity.id &&
              // A seed still in its pre-submit phase this long after it was written never sent
              // anything: its tab went away. Holding the visitor on "you already withdrew" for it
              // leaves them no way back to a claim nothing has spent.
              !isAbandonedSeed(r, Date.now()),
          )
        : undefined,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [records, identity, tick],
  )
}
