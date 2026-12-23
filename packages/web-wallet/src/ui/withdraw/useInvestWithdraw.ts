import { useMemo, useRef, useState } from "react"
import { formatUnits, getAddress, isAddress, parseUnits } from "viem"
import type { InvestLineFigures } from "@obsidion/front-core"
import { useLookup, useStore } from "@obsidion/front-core/react"
import { isPasskeyCancelled } from "@obsidion/passkey-web"
import { actionFailed } from "@obsidion/wallet-features/failureCode"
import {
  investFigures,
  investWithdrawFee,
  investWithdrawMax,
  selectInvestBurn,
  type InvestWithdrawSide,
  selectInvestWithdrawLines,
  selectInvestWithdrawProblem,
  selectInvestWithdrawRequest,
} from "@obsidion/wallet-features/flows/withdraw/investWithdraw"
import { openInvestWithdrawFlow } from "@obsidion/wallet-features/flows/withdraw/investWithdrawFlow"
import {
  useCurrentOperation,
  useUserFlowActive,
} from "@obsidion/wallet-features/flows/operations/useOperations"
import { assetSymbol } from "@obsidion/wallet-features/flows/token/assetUnits"
import type { AcrossOutToken } from "@obsidion/sdk"
import { busyLabelOf } from "@obsidion/wallet-features/operations/operationCopy"
import { tipsOf } from "@obsidion/wallet-features/fees/refusedTips"
import { useAnalytics } from "../../lib/analytics"
import { useOpenSession, useSession } from "../../session/session"
import { useSponsoredActionBlock } from "../allowance/SponsoredActionNotice"
import { amountError } from "../parts/format"
import { useProvingOutcome } from "../parts/hooks"
import { useScreenedAddress } from "../parts/screening"
import { useScreenFlow } from "../parts/useScreenFlow"

const QUOTE_DEBOUNCE_MS = 400
const SCREEN_DEBOUNCE_MS = 300
const SCREEN_WAIT_MS = 5_000

/** An investing asset's withdrawal, as {@link useInvestWithdraw} hands it to a view. */
export type InvestWithdrawal = ReturnType<typeof useInvestWithdraw>

/**
 * An investing asset's withdrawal through its exit, for every view that sends one: the amount
 * and Max over `line`'s units, the address's screening, the quote and its problems, and the Ether
 * page's withdrawal flow. `line` unset, nothing is priced or sent. A new asset, or none, starts an empty
 * form. `onClose` runs once a burn went out. `chainId` is where it lands, Ethereum unless given.
 */
export function useInvestWithdraw({
  line,
  address,
  chainId,
  token = "ETH",
  onClose,
}: {
  line: InvestLineFigures | undefined
  /** The address as typed or chosen. */
  address: string
  chainId?: number
  /** What it lands as: ETH unless given, and on another network any token Across lands there. */
  token?: AcrossOutToken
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
  const { l1ChainId } = session.page.config
  const destination = chainId ?? l1ChainId
  const onEthereum = destination === l1ChainId

  const [amount, setAmount] = useState("")
  const [side, setSide] = useState<InvestWithdrawSide>("from")
  const [maxed, setMaxed] = useState(false)
  const left = useRef(false)

  const typed = address.trim()
  const recipient = line && isAddress(typed) ? getAddress(typed) : null
  const screened = useScreenedAddress(recipient, {
    debounceMs: SCREEN_DEBOUNCE_MS,
    waitMs: SCREEN_WAIT_MS,
    ...(onEthereum ? {} : { chainId: destination }),
  })

  const max = asset && investWithdrawMax(units, asset.txAmountCap)
  // While Max stands the withdrawal takes every unit it may, to the last wei.
  if (maxed && max !== undefined && formatUnits(max, decimals) !== amount)
    setAmount(formatUnits(max, decimals))
  const typedError = asset ? amountError(amount, decimals) : undefined
  const typedAtomic = asset && amount && !typedError ? parseUnits(amount, decimals) : undefined
  // The fee last quoted for this asset: shown faded while a new amount is quoted, and added to a
  // typed To.
  const [lastFee, setLastFee] = useState<bigint>()
  // The fee a typed To is burned with, held for that text so a new quote does not move it again.
  const [solved, setSolved] = useState<{ text: string; fee: bigint }>()
  const { burn: atomic, solving } = selectInvestBurn({
    side,
    typed: typedAtomic,
    fee: side === "to" && solved?.text === amount ? solved.fee : undefined,
  })
  const cleared = screened.cleared ? recipient : null
  const [formFor, setFormFor] = useState(asset?.id)
  if (formFor !== asset?.id) {
    setFormFor(asset?.id)
    setAmount("")
    setSide("from")
    setMaxed(false)
    setLastFee(undefined)
    setSolved(undefined)
  }
  // Each network and token has fees of its own: a new one keeps the amount, not the fee.
  const route = `${destination}:${token}`
  const [feesFor, setFeesFor] = useState(route)
  if (feesFor !== route) {
    setFeesFor(route)
    setLastFee(undefined)
    setSolved(undefined)
  }
  const request = useMemo(
    () =>
      asset &&
      selectInvestWithdrawRequest({
        asset: asset.id,
        amount: atomic,
        units,
        cap: asset.txAmountCap,
        recipient: cleared,
        chainId: destination,
        token,
      }),
    [asset, atomic, units, cleared, destination, token],
  )
  const quote = useLookup(request, session.investWithdrawQuote, { delayMs: QUOTE_DEBOUNCE_MS })
  const answered = quote.status === "answered" ? quote.value : undefined
  const answeredFee = answered && investWithdrawFee(answered)
  if (answeredFee !== undefined && answeredFee !== lastFee) setLastFee(answeredFee)
  // A To under the fee is refused, but the refusal names the fee, which the burn adds on top.
  const refusedFee = quote.status === "failed" ? tipsOf(quote.error) : undefined
  const solvedFee = answeredFee ?? refusedFee
  if (solvedFee !== undefined && solving) setSolved({ text: amount, fee: solvedFee })
  // The quote that priced To alone only names the fee: it is not the withdrawal.
  const quoted = solving ? undefined : answered
  const problem = asset
    ? selectInvestWithdrawProblem({ amount: atomic, units, cap: asset.txAmountCap }, quote, tipsOf)
    : undefined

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
    cap: asset?.txAmountCap,
    figures,
    onEthereum,
  })

  return {
    symbol,
    decimals,
    units,
    figure,
    priced,
    amount,
    side,
    /** A typed From, which ends Max. */
    type: (text: string) => {
      setSide("from")
      setMaxed(false)
      setAmount(text)
    },
    /** A typed To, burned with the last quoted fee on top, or with the fee its own quote names. */
    typeTo: (text: string) => {
      setSide("to")
      setMaxed(false)
      setAmount(text)
      setSolved(lastFee === undefined ? undefined : { text, fee: lastFee })
    },
    max,
    useMax: () => {
      setSide("from")
      setMaxed(true)
    },
    atomic,
    /** A typed To waits for the quote that names its fee. */
    solving,
    recipient,
    screened,
    screenFailed: lines.screenFailed,
    /** Screening has not answered yet, so the withdrawal waits. */
    checking: lines.checking,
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
    addressLine: lines.addressLine,
    problemLine: lines.problemLine,
    fee: lines.fee,
    lastFee: lastFee === undefined ? undefined : priced(lastFee),
    receives: lines.receives,
  }
}
