import type {
  EngineInvestLine,
  InvestWithdrawFigures,
  InvestWithdrawProblem,
  InvestWithdrawQuote,
} from "@obsidion/mobile-engine/protocol"
import webCopy from "@obsidion/wallet-features/invest/InvestWithdrawSheet/InvestWithdrawSheet.copy"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo } from "react-native"
import {
  Button,
  DetailRows,
  Disc,
  Field,
  haptic,
  NoteLine,
  Sheet,
  SheetHead,
  size,
  TextButton,
} from "@obsidion/mobile-ds"
import { useEngineReply } from "../../hooks/useEngineReply"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { atNode, paymentSince, sheetBeat } from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import { isEthAddress, shortAddress } from "../../logic/withdraw/withdraw"
import { copy as savingsCopy } from "../../logic/savings/savingsMove.copy"
import { AmountForm } from "../AmountForm/AmountForm"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { Held, Wait } from "../PaySheet/PaySheet"
import { copy as payCopy } from "../PaySheet/PaySheet.copy"

interface Props {
  engine: EngineClient
  /** The investing asset it withdraws, which the account holds some of. */
  line: EngineInvestLine
  /** No account is open: a form has nothing to withdraw from. */
  signedOut: boolean
  hidden: boolean
  /** iOS or Android ended the app's background time while the withdrawal ran. */
  paused: boolean
  sends: Sends
  onClose(): void
  /** The person confirmed the withdrawal, which the sheet now carries. */
  onConfirmed?(): void
}

/**
 * Withdraw from Invest, as the web's Invest withdraw sheet: an Ethereum address and an amount of
 * the asset, priced by the page, then its review, the passkey, and the withdrawal on its way. The
 * address gets ETH. It goes through the pay sheet's queue (`Sends`), so it waits for the last
 * payment and asks the passkey only with the app in front. Its figures are the asset's, never
 * dollars, so Wallet's payment notice leaves it to this sheet.
 */
export function InvestWithdrawSheet({
  engine,
  line,
  signedOut,
  hidden,
  paused,
  sends,
  onClose,
  onConfirmed,
}: Props) {
  const demo = !!engine.demo
  const { symbol } = line
  const payment = useSyncExternalStore(engine.payment.subscribe, engine.payment.get)
  const sent = useSyncExternalStore(sends.subscribe, sends.get)
  const mine = sent?.request.method === "investWithdraw" ? sent : undefined
  const resumed = mine?.request.method === "investWithdraw" ? mine.request.params : undefined
  const went = mine?.step === "asked" ? mine : undefined
  const waitingSince = mine && !went ? mine.confirmedAt : undefined
  const { outcome, failure: refused } = went?.result ?? {}
  // A sheet shown again while its withdrawal runs opens on the review it was confirmed from.
  const [address, setAddress] = useState(resumed?.address ?? "")
  const [amount, setAmount] = useState(resumed?.amount ?? "")
  const [maxed, setMaxed] = useState(false)
  const [step, setStep] = useState<"form" | "review">(mine ? "review" : "form")
  /** The figures the person confirmed, which the withdrawal on its way shows. */
  const [reviewed, setReviewed] = useState<InvestWithdrawFigures | undefined>(resumed?.reviewed)
  const typed = address.trim()
  const ask = { id: line.id, address: typed, amount }
  const quoted = useEngineReply(engine, "quoteInvestWithdrawal", ask)
  const quote = quoted.value
  /** The last quote for any ask, so Max and the limit stay while the next one is priced. */
  const [last, setLast] = useState<InvestWithdrawQuote>()
  useEffect(() => {
    if (quote) setLast(quote)
  }, [quote])
  const max = (quote ?? last)?.max
  // While Max stands the withdrawal takes every unit it may.
  useEffect(() => {
    if (maxed && max !== undefined && max !== amount) setAmount(max)
  }, [maxed, max, amount])
  const ours = went ? paymentSince(payment, went.at) : undefined
  const failure = refused ?? (ours?.step === "failed" ? ours.failure : undefined)
  // The page reads the price again after a refusal, so the review shows the new one.
  const { retry } = quoted
  useEffect(() => {
    if (refused) retry()
  }, [refused, retry])
  /** The network had the withdrawal's burn before it failed, so its funds may have moved. */
  const reached = !!failure && !!ours && atNode(ours)
  const working = !!went && !went.result && !went.carried
  const onItsWay = !!went && !failure && (outcome?.kind === "sent" || !!went.carried)
  useEffect(() => {
    if (signedOut && !working && !onItsWay) onClose()
  }, [signedOut, working, onItsWay, onClose])

  const what = fill(webCopy.summaryAmount, { amount: `${amount} ${symbol}` })
  const cancel = () => {
    if (sends.cancel()) onClose()
  }
  const figures = quote?.figures
  const onConfirm = () => {
    if (!figures) return
    setReviewed(figures)
    onConfirmed?.()
    sends.pay({ method: "investWithdraw", params: { ...ask, reviewed: figures } })
  }

  if (onItsWay) {
    return (
      <Sheet onClose={onClose}>
        <OnItsWay symbol={symbol} receives={quote?.receivesText} onDone={onClose} />
      </Sheet>
    )
  }
  if (waitingSince !== undefined) {
    return (
      <Sheet onClose={cancel}>
        {mine?.step === "held" ? (
          <Held what={what} onSend={sends.sendAnyway} onCancel={cancel} />
        ) : (
          <Wait beat="landing" since={waitingSince} what={what} paused={false} demo={demo} />
        )}
      </Sheet>
    )
  }
  if (went && working) {
    return (
      <Sheet>
        <Wait
          beat={sheetBeat(ours)}
          since={ours?.since ?? went.at}
          what={what}
          paused={paused}
          demo={demo}
        />
      </Sheet>
    )
  }

  if (step === "review" && (figures || reviewed)) {
    return (
      <Sheet onClose={onClose}>
        <SheetHead
          title={fill(webCopy.title, { symbol })}
          onBack={
            reached
              ? undefined
              : () => {
                  sends.clear()
                  setStep("form")
                }
          }
          onClose={onClose}
        />
        <DetailRows
          rows={[
            { label: webCopy.from, value: webCopy.invest },
            { label: webCopy.to, value: shortAddress(typed), spoken: typed },
            { label: webCopy.amount, value: `${amount} ${symbol}` },
            { label: webCopy.fee, value: quote?.feeText ?? webCopy.noFigure },
            { label: webCopy.receives, value: quote?.receivesText ?? webCopy.noFigure },
          ]}
        />
        <NoteLine icon="info" label={webCopy.arrival} />
        {failure && <FailureMessage failure={failure} reports={engine.reports} />}
        {quoted.failure && (
          <FailureMessage failure={quoted.failure} reports={engine.reports} onRetry={retry} />
        )}
        {/* A burn the network had may have moved the funds, so a second confirm could pay twice. */}
        <Button
          title={fill(webCopy.confirm, { symbol })}
          isDisabled={!figures || reached}
          busy={!quote && !quoted.failure}
          onPress={onConfirm}
        />
      </Sheet>
    )
  }

  const invalid = !!typed && (typed.length >= 42 || !/^(0(x[0-9a-fA-F]*)?)?$/.test(typed))
  const complete = isEthAddress(typed) && amount !== ""
  const units = hidden ? payCopy.hidden : line.unitsText ?? webCopy.noFigure
  return (
    <Sheet onClose={onClose}>
      <AmountForm
        title={fill(webCopy.title, { symbol })}
        onClose={onClose}
        amount={amount}
        onAmount={(next) => {
          setMaxed(false)
          setAmount(next)
        }}
        available={{
          text: `${webCopy.available} ${units}`,
          label: hidden ? `${webCopy.available} ${payCopy.hiddenSpoken}` : undefined,
        }}
        action={max ? { label: webCopy.max, onPress: () => setMaxed(true) } : undefined}
        limit={amount && quote?.problem ? problemWords(quote.problem, line, quote) : undefined}
        submit={webCopy.review}
        ready={!!figures}
        busy={complete && !quote && !quoted.failure}
        onSubmit={() => setStep("review")}
      >
        <Field
          label={webCopy.address.label}
          placeholder={webCopy.address.placeholder}
          value={address}
          onChangeText={setAddress}
          autoCapitalize="none"
          error={invalid && !isEthAddress(typed) ? webCopy.address.invalid : undefined}
          trailing={
            address ? (
              <TextButton label={webCopy.address.clear} onPress={() => setAddress("")} />
            ) : (
              <TextButton
                label={webCopy.address.paste}
                onPress={() => void Clipboard.getStringAsync().then((text) => setAddress(text))}
              />
            )
          }
        />
        {figures && (
          <DetailRows
            rows={[
              { label: webCopy.fee, value: quote?.feeText ?? webCopy.noFigure },
              { label: webCopy.receives, value: quote?.receivesText ?? webCopy.noFigure },
            ]}
          />
        )}
        <NoteLine icon="info" label={webCopy.arrival} />
        {quoted.failure && (
          <FailureMessage failure={quoted.failure} reports={engine.reports} onRetry={retry} />
        )}
      </AmountForm>
    </Sheet>
  )
}

/** Why the amount can't go, as the web's sheet says it. */
function problemWords(
  problem: InvestWithdrawProblem,
  line: EngineInvestLine,
  quote: InvestWithdrawQuote,
): string {
  switch (problem.kind) {
    case "overspent":
      return fill(webCopy.overspent, { available: line.unitsText ?? webCopy.noFigure })
    case "limit":
      return fill(webCopy.limit, { limit: quote.limitText })
    case "fee":
      return problem.feeText
        ? fill(webCopy.feeNotCovered, { fee: problem.feeText })
        : webCopy.feeOverAmount
    case "unquoted":
      return webCopy.unquoted
  }
}

/** The withdrawal passed its passkey and is on its way to the address. */
function OnItsWay({
  symbol,
  receives,
  onDone,
}: {
  symbol: string
  receives?: string
  onDone(): void
}) {
  const title = fill(webCopy.working, { symbol })
  // VoiceOver's focus was on the wait, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(title)
    haptic("success")
  }, [title])
  return (
    <>
      <SheetHead
        mark={<Disc icon="check" tone="good" size={size.waitMark} />}
        title={title}
        subtitle={webCopy.arrival}
        onClose={onDone}
      />
      {receives && <DetailRows rows={[{ label: webCopy.receives, value: receives }]} />}
      <Button title={savingsCopy.done.button} onPress={onDone} />
    </>
  )
}
