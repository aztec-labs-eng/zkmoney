import { useMemo, useRef, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { InvestLineFigures } from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import { unitsUsd } from "@obsidion/wallet-features/flows/invest/investView"
import {
  investWithdrawFee,
  investWithdrawMax,
  selectInvestFasterCovers,
  selectInvestWithdrawProblem,
  selectInvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/invest/investWithdraw"
import {
  useSpeedChoice,
  useSpeedOutcome,
} from "@obsidion/wallet-features/flows/withdraw/useSpeedChoice"
import { openInvestWithdrawFlow } from "@obsidion/wallet-features/flows/invest/investWithdrawFlow"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import { assetFigure } from "@obsidion/wallet-features/format"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { tipsOf } from "@obsidion/wallet-features/savings/moveFee"
import copy from "@obsidion/wallet-features/invest/InvestWithdrawSheet/InvestWithdrawSheet.copy"
import quoteCopy from "@obsidion/wallet-features/withdraw/withdrawQuote.copy"
import { useAnalytics } from "../../lib/analytics"
import { fmt } from "../../lib/fmt"
import { useOpenSession, useSession } from "../../session/session"
import { useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { amountError } from "../parts/format"
import { useProvingOutcome } from "../parts/hooks"
import { useScreenedAddress } from "../parts/screening"
import { useScreenFlow } from "../parts/useScreenFlow"
import { FASTER_BLOCKED_COPY } from "../withdraw/speedChoice"

const QUOTE_DEBOUNCE_MS = 400
const SCREEN_DEBOUNCE_MS = 300
const SCREEN_WAIT_MS = 5_000

/** An investing asset's withdrawal as ETH, as {@link useInvestWithdraw} hands it to a view. */
export type InvestWithdrawal = ReturnType<typeof useInvestWithdraw>

/**
 * An investing asset's withdrawal as ETH, for every view that sends one: the amount and Max over
 * `line`'s units, the address's screening, the quote and its problems, and the Ether page's
 * withdrawal flow. `line` unset, nothing is priced or sent. `onClose` runs once a burn went out.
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
  const figure = (atomic: bigint | undefined) =>
    atomic === undefined ? copy.noFigure : assetFigure(atomic, decimals, symbol)
  /** The figure beside its worth in dollars, once the asset's price is read. */
  const priced = (atomic: bigint | undefined) => {
    const usd = atomic === undefined ? undefined : unitsUsd(atomic, decimals, line?.price)
    return usd ? fmt(copy.priced, { amount: figure(atomic), usd }) : figure(atomic)
  }

  const [amount, setAmount] = useState("")
  const [maxed, setMaxed] = useState(false)
  const left = useRef(false)

  const typed = address.trim()
  const recipient = line && isAddress(typed) ? getAddress(typed) : null
  const screened = useScreenedAddress(recipient, {
    debounceMs: SCREEN_DEBOUNCE_MS,
    waitMs: SCREEN_WAIT_MS,
  })
  const screening = screened.verdict?.status
  const screenFailed = screening === "error" || (screening === "screening" && screened.late)

  const max = asset && investWithdrawMax(units, asset.txAmountCap)
  // While Max stands the withdrawal takes every unit it may, to the last wei.
  if (maxed && max !== undefined && formatUnits(max, decimals) !== amount)
    setAmount(formatUnits(max, decimals))
  const typedError = asset ? amountError(amount, decimals) : undefined
  const atomic = amount && !typedError ? parseUnits(amount, decimals) : undefined
  const cleared = screened.cleared ? recipient : null
  // Faster on wrapped ether's own bridge; it opens on Standard whatever the tip.
  const choice = useSpeedChoice(session, {
    active: !!line,
    initialSpeed: "standard",
    offers: session.investFasterOffer,
  })
  const proverTip = choice.pricedTip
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
  const speed = useSpeedOutcome(choice, covers, FASTER_BLOCKED_COPY)

  const outcome = useProvingOutcome("withdraw")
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
  const busy = useUserFlowActive(session)
  const busyLabel = busyLabelOf(useCurrentOperation(useOpenSession()))
  const unsponsored = useSponsoredActionBlock(!!line && phase === "review")

  const confirm = async () => {
    if (!request || !quoted) return
    outcome.start("building")
    const sent = await flow.confirm(request, quoted)
    outcome.finish()
    if (sent && !left.current) onClose()
  }
  const leave = () => {
    left.current = true
    outcome.finish()
    onClose()
  }

  const addressLine =
    typed && !isAddress(typed)
      ? copy.address.invalid
      : screening === "blocked"
      ? copy.address.blocked
      : screenFailed
      ? copy.address.unchecked
      : screening === "screening"
      ? copy.address.checking
      : undefined
  const problemLine =
    typedError ??
    (problem?.kind === "overspent"
      ? fmt(copy.overspent, { available: figure(units) })
      : problem?.kind === "limit"
      ? fmt(copy.limit, { limit: figure(asset?.txAmountCap) })
      : problem?.kind === "fee"
      ? problem.fee === undefined
        ? copy.feeOverAmount
        : fmt(copy.feeNotCovered, { fee: figure(problem.fee) })
      : problem?.kind === "unquoted"
      ? copy.unquoted
      : undefined)
  const fee = {
    label: copy.fee,
    value: priced(quoted && investWithdrawFee(quoted)),
    ...(quoted?.protocolFee
      ? { note: fmt(quoteCopy.protocolFee, { fee: priced(quoted.protocolFee) }) }
      : {}),
  }
  const receives = { label: copy.receives, value: priced(quoted?.receives) }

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
    screenFailed,
    quote,
    quoted,
    flow,
    phase,
    requoted,
    busy,
    busyLabel,
    unsponsored,
    confirm,
    leave,
    addressLine,
    problemLine,
    fee,
    receives,
    /** The Standard/Faster choice, its outcome, and the tip in the asset. */
    speed: { choice, outcome: speed, tipFigure: figure },
  }
}
