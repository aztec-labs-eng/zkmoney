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
import { VOUCHER_ANSWER_MS, voucherAnswer } from "../../paylink/linkVoucher"
import { selectLinkWithdrawal } from "../../paylink/linkWithdrawal"
import type { PaymentLink } from "../../paylink/types"
import copy from "../../paylink/linkVoucher.copy"

export type PaylinkKit = Omit<SponsoredPaylinkDeps, "account">

type RollupPage = { page: Pick<Page, "networkId"> }

type KitSession = PaylinkKit["session"] &
  Pick<Session, "page" | "token" | "teeSigner" | "contractService"> &
  RollupPage

type ExitSession = PaylinkExitDeps["session"] &
  Pick<Session, "page" | "teeSigner" | "contractService"> &
  RollupPage

export function usePaylinkKit(session: KitSession): PaylinkKit | undefined {
  const rollupAddress = useStore(session.page.networkId)
  const token = useStore(session.token ?? NO_SERVICE, serviceStatus)
  const teeSigner = useStore(session.teeSigner, serviceStatus)
  const contracts = useStore(session.contractService, serviceStatus)
  const ready =
    !!rollupAddress && token === "ready" && teeSigner === "ready" && contracts === "ready"
  return useMemo(
    () => (ready ? { rollupAddress, session } : undefined),
    [ready, rollupAddress, session],
  )
}

export function usePaylinkDeps(
  session: KitSession & Pick<Session, "account">,
): SponsoredPaylinkDeps | undefined {
  const kit = usePaylinkKit(session)
  const unlocked = useStore(session.account ?? NO_SERVICE, serviceStatus) === "ready"
  return useMemo(() => (kit && unlocked ? { ...kit } : undefined), [kit, unlocked])
}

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

export function useLinkVoucher(
  session: ExitSession & { linkVouchers: ReturnType<typeof linkVouchers> },
  link: PaymentLink | null | undefined,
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
  const eligible = !!link && link.status === "unclaimed"
  const fragment = eligible && enabled ? link.fragment : undefined
  const [began, setBegan] = useState({ fragment, token: link?.tokenAddress })
  if (began.fragment !== fragment) setBegan({ fragment, token: link?.tokenAddress })
  const token = began.fragment === fragment ? began.token : link?.tokenAddress
  const entry = fragment ? session.linkVouchers(fragment, token, deadlineMs) : undefined
  const state = useStore(entry ?? UNREAD)
  const retry = useCallback(() => entry?.refresh(), [entry])
  const { uses, failed } = voucherAnswer(state, eligible)
  return { uses, deps, error: failed ? copy.failed : undefined, retry }
}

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
