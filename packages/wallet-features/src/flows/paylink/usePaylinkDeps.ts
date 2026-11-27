import { useCallback, useMemo, useState } from "react"
import {
  NO_SERVICE,
  UNREAD,
  serviceStatus,
  type linkVouchers,
  type Page,
  type Session,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import { useStore } from "@obsidion/front-core/react"
import { useWithdrawals } from "../withdraw/useWithdrawals"
import { linkWithdrawalIdentity, type PaylinkExitDeps } from "./paylinkExit"
import type { SponsoredPaylinkDeps } from "./sponsoredPaylink"
import { selectLinkWithdrawal } from "../../paylink/linkWithdrawal"
import type { PaymentLink } from "../../paylink/types"
import copy from "../../paylink/linkVoucher.copy"

/** The paylink deps once the PXE, contracts and enclave are up, before an account signs. */
export type PaylinkKit = Omit<SponsoredPaylinkDeps, "account">

/** What the deps read of the front's page beside what the calls do: the rollup it is on. */
type RollupPage = { page: Pick<Page, "networkId"> }

/** The session a sponsored paylink call runs in, with the services the deps wait on. */
type KitSession = PaylinkKit["session"] &
  Pick<Session, "page" | "token" | "teeSigner" | "contractService"> &
  RollupPage

/** The session a bearer cash-out runs in, with the services the deps wait on. */
type ExitSession = PaylinkExitDeps["session"] &
  Pick<Session, "page" | "teeSigner" | "contractService"> &
  RollupPage

/**
 * Everything a sponsored paylink call needs except the signing account — live on the visitor
 * page, where the PXE is up but the passkey has not been reused yet.
 */
export function usePaylinkKit(session: KitSession): PaylinkKit | undefined {
  const rollupAddress = useStore(session.page.networkId)
  const token = useStore(session.token ?? NO_SERVICE, serviceStatus)
  const teeSigner = useStore(session.teeSigner, serviceStatus)
  const contracts = useStore(session.contractService, serviceStatus)
  const ready =
    !!rollupAddress && token === "ready" && teeSigner === "ready" && contracts === "ready"
  // A rebuilt service passes through loading, so whatever read the deps reads again.
  return useMemo(
    () => (ready ? { rollupAddress, session } : undefined),
    [ready, rollupAddress, session],
  )
}

/**
 * Everything a sponsored paylink call needs, or undefined until all contexts are live —
 * `rollupAddress` hydrates one node call after the wallet, so the gate covers both.
 */
export function usePaylinkDeps(
  session: KitSession & Pick<Session, "account">,
): SponsoredPaylinkDeps | undefined {
  const kit = usePaylinkKit(session)
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  return useMemo(() => (kit && unlocked ? { ...kit } : undefined), [kit, unlocked])
}

/**
 * What a bearer cash-out needs: the PXE-backed wallet, the contracts, and the enclave co-signer —
 * no account, since the whole point is a holder who has none. Undefined until the enclave connects.
 */
export function useLinkExitDeps(session: ExitSession): PaylinkExitDeps | undefined {
  const rollupAddress = useStore(session.page.networkId)
  const teeSigner = useStore(session.teeSigner, serviceStatus)
  const contracts = useStore(session.contractService, serviceStatus)
  const ready = !!rollupAddress && teeSigner === "ready" && contracts === "ready"
  return useMemo(
    () => (ready ? { rollupAddress, session } : undefined),
    [ready, rollupAddress, session],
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
  session: ExitSession &
    Pick<Session, "wallet"> & { linkVouchers: ReturnType<typeof linkVouchers> },
  link: PaymentLink | null | undefined,
  /** `enabled: false` holds the read (answer stays unknown): for a caller whose own read of the
   *  escrow is still running, which a fresh escrow's note must land for first. `deadlineMs`: how
   *  long the read may take before it counts as failed, for a caller with a wait budget of its own. */
  {
    enabled = true,
    deadlineMs = VOUCHER_ANSWER_MS,
  }: { enabled?: boolean; deadlineMs?: number } = {},
): {
  uses: number | undefined
  deps: PaylinkExitDeps | undefined
  error: string | undefined
  retry: () => void
} {
  const deps = useLinkExitDeps(session)
  // Checking funding requires neither an account nor the signer used for the eventual burn.
  const walletBuilt = useStore(session.wallet, serviceStatus) === "ready"
  const contracts = useStore(session.contractService, serviceStatus) === "ready"
  const eligible = !!link && link.status === "unclaimed"
  // The deadline bounds the chain read, not the wallet boot that precedes it.
  const fragment = eligible && enabled && walletBuilt && contracts ? link.fragment : undefined
  // The token the page's own read had found when this read began, so the voucher read skips its
  // own read of the note, and a token found later doesn't start the read again.
  const [began, setBegan] = useState({ fragment, token: link?.tokenAddress })
  if (began.fragment !== fragment) setBegan({ fragment, token: link?.tokenAddress })
  const token = began.fragment === fragment ? began.token : link?.tokenAddress
  const entry = fragment ? session.linkVouchers(fragment, token, deadlineMs) : undefined
  const state = useStore(entry ?? UNREAD)
  const retry = useCallback(() => entry?.refresh(), [entry])
  // A read under way, a retry's included, answers nothing yet.
  const read = state.refreshing ? undefined : state
  const failed = read?.status === "failed" || read?.error !== undefined
  return {
    uses: eligible ? (read?.status === "ready" && !failed ? read.value : undefined) : 0,
    deps,
    error: eligible && failed ? copy.failed : undefined,
    retry,
  }
}

/**
 * This browser's own cash-out of this link, if it made one. A spent escrow reads as claimed on
 * chain, so without this the holder who just withdrew would be told someone else took the money.
 * Mounting also resumes the chain watcher, so a reopened link keeps advancing its withdrawal.
 *
 * A `failed` record is not one: the cash-out throws only pre-mine, so the escrow still holds the
 * funds and the link can be cashed out again. Reporting it would tell the holder they withdrew and
 * take away the retry, with the money still sitting there. Nor is a registration burn: the link
 * paid for this wallet's own account, and the signup that started it is still on screen.
 */
export function useLinkWithdrawal(
  session: Parameters<typeof useWithdrawals>[0],
  link: PaymentLink | null | undefined,
): WithdrawalRecord | undefined {
  const { records } = useWithdrawals(session)
  const fragment = link?.fragment
  const identity = useMemo(() => {
    if (!fragment) return undefined
    try {
      return linkWithdrawalIdentity(fragment)
    } catch {
      return undefined
    }
  }, [fragment])
  return useMemo(
    () => (identity ? selectLinkWithdrawal(records, identity.id) : undefined),
    [records, identity],
  )
}
