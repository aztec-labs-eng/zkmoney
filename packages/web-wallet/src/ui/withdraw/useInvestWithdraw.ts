import { useMemo, useRef, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { InvestLineFigures } from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import {
  investFigures,
  investWithdrawMax,
  selectInvestFasterCovers,
  selectInvestReviewRequoted,
  selectInvestWithdrawLines,
  selectInvestWithdrawProblem,
  selectInvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import {
  useSpeedChoice,
  useSpeedOutcome,
  type SpeedChoice,
  type SpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import { openInvestWithdrawFlow } from "@obsidion/wallet-features/flows/withdraw/investWithdrawFlow"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { tipsOf } from "@obsidion/wallet-features/fees/refusedTips"
import { useAnalytics } from "../../lib/analytics"
import { useOpenSession, useSession } from "../../session/session"
import { useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { amountError } from "../parts/format"
import { useProvingOutcome } from "../parts/hooks"
import { useScreenedAddress } from "../parts/screening"
import { useScreenFlow } from "../parts/useScreenFlow"
import { FASTER_BLOCKED_COPY } from "./speedChoice"

const QUOTE_DEBOUNCE_MS = 400
const SCREEN_DEBOUNCE_MS = 300
const SCREEN_WAIT_MS = 5_000

/** An investing asset's withdrawal, as {@link useInvestWithdraw} hands it to a view. */
export type InvestWithdrawal = ReturnType<typeof useInvestWithdraw>

/**
 * An investing asset's withdrawal through its exit, for every view that sends one: the amount and Max over
 * `line`'s units, the address's screening, the quote and its problems, and the Ether page's
 * withdrawal flow. `line` unset, nothing is priced or sent. A new asset, or none, starts an empty
 * form. `onClose` runs once a burn went out.
 */
export function useInvestWithdraw({
  line,
  address,
  onClose,
}: {
  line: InvestLineFigures | undefined
  /** The address as typed or chosen. */
  address: string
  onClose: () => void
}) {
  const session = useSession()
  const analytics = useAnalytics()
  const asset = line?.asset
  const units = line?.units
  const decimals = asset?.decimals ?? 0
  const symbol = asset ? assetSymbol(session.page.config.investCopy, asset.id) : ""
  const figures = investFigures(symbol, decimals, line?.price)
  const { figure, priced } = figures

  const [amount, setAmount] = useState("")
  const [maxed, setMaxed] = useState(false)
  // The speed the review was opened on: no later quote moves its tip.
  const [reviewed, setReviewed] = useState<{ choice: SpeedChoice; outcome: SpeedOutcome }>()
  const left = useRef(false)

  const typed = address.trim()
  const recipient = line && isAddress(typed) ? getAddress(typed) : null
  const screened = useScreenedAddress(recipient, {
    debounceMs: SCREEN_DEBOUNCE_MS,
    waitMs: SCREEN_WAIT_MS,
  })

  const max = asset && investWithdrawMax(units, asset.txAmountCap)
  // While Max stands the withdrawal takes every unit it may, to the last wei.
  if (maxed && max !== undefined && formatUnits(max, decimals) !== amount)
    setAmount(formatUnits(max, decimals))
  const typedError = asset ? amountError(amount, decimals) : undefined
  const atomic = asset && amount && !typedError ? parseUnits(amount, decimals) : undefined
  const cleared = screened.cleared ? recipient : null
  // Faster on the asset's own bridge; it opens on Standard whatever the tip.
  const choice = useSpeedChoice(session, {
    active: !!line,
    initialSpeed: "standard",
    offers: asset && session.investFasterOffer(asset.id),
  })
  const [formFor, setFormFor] = useState(asset?.id)
  if (formFor !== asset?.id) {
    setFormFor(asset?.id)
    setAmount("")
    setMaxed(false)
    choice.setSpeed("standard")
  }
  const proverTip = reviewed ? reviewed.outcome.proverTip : choice.pricedTip
  const request = useMemo(
    () =>
      asset &&
      selectInvestWithdrawRequest({
        asset: asset.id,
        amount: atomic,
        units,
        cap: asset.txAmountCap,
        recipient: cleared,
        proverTip,
      }),
    [asset, atomic, units, cleared, proverTip],
  )
  const quote = useLookup(request, session.investWithdrawQuote, { delayMs: QUOTE_DEBOUNCE_MS })
  const quoted = quote.status === "answered" ? quote.value : undefined
  const problem = asset
    ? selectInvestWithdrawProblem({ amount: atomic, units, cap: asset.txAmountCap }, quote, tipsOf)
    : undefined
  const covers = selectInvestFasterCovers(atomic, quote, tipsOf, choice.offer?.proverTip)
  const outcome = useSpeedOutcome(choice, covers, FASTER_BLOCKED_COPY)

  const proving = useProvingOutcome("withdraw")
  const flow = useScreenFlow(
    {
      screener: screened.screener,
      symbol,
      requote: quote.retry,
      cancelled: isPasskeyCancelled,
      failed: (error: unknown) => {
        actionFailed(analytics.fireEvent, "invest:withdraw", error)
        if (!left.current) session.page.platform.errors.report(error, "invest:withdraw")
      },
    },
    (latest) => openInvestWithdrawFlow(session, latest),
  )
  const { phase, requoted } = useStore(flow.state)
  const reviewing = phase !== "form"
  if (reviewing && !reviewed) setReviewed({ choice, outcome })
  if (!reviewing && reviewed) setReviewed(undefined)
  const speed = reviewed ?? { choice, outcome }
  const frozenCovers = reviewed && selectInvestFasterCovers(atomic, quote, tipsOf, proverTip)
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(!!line && phase === "review")

  const confirm = async () => {
    if (!request || !quoted) return
    proving.start("building")
    const sent = await flow.confirm(request, quoted)
    proving.finish()
    if (sent && !left.current) onClose()
  }
  const leave = () => {
    left.current = true
    proving.finish()
    onClose()
  }

  const lines = selectInvestWithdrawLines({
    address,
    screening: screened.verdict
      ? { status: screened.verdict.status, late: screened.late }
      : undefined,
    typedError,
    problem,
    quoted,
    units,
    cap: asset?.txAmountCap,
    symbol,
    figures,
  })

  return {
    symbol,
    decimals,
    units,
    figure,
    priced,
    amount,
    /** A typed amount, which ends Max. */
    type: (text: string) => {
      setMaxed(false)
      setAmount(text)
    },
    max,
    useMax: () => setMaxed(true),
    atomic,
    recipient,
    screened,
    screenFailed: lines.screenFailed,
    quote,
    quoted,
    flow,
    phase,
    requoted: selectInvestReviewRequoted(requoted, reviewed ? proverTip : 0n, frozenCovers),
    busy,
    busyLabel,
    unsponsored,
    confirm,
    leave,
    addressLine: lines.addressLine,
    problemLine: lines.problemLine,
    fee: lines.fee,
    receives: lines.receives,
    /** The Standard/Faster choice and its outcome, as the review froze them, and the tip's figure. */
    speed: { ...speed, tipFigure: figure },
  }
}
