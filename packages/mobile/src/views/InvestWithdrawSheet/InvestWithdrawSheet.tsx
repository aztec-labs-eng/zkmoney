import type {
  EngineFailure,
  EngineInvestLine,
  InvestWithdrawProblem,
  InvestWithdrawQuote,
} from "@obsidion/mobile-engine/protocol"
import webCopy from "@obsidion/wallet-features/withdraw/investWithdraw.copy"
import * as Clipboard from "expo-clipboard"
import { useEffect, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, StyleSheet, View } from "react-native"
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
  space,
  Text,
  TextButton,
  type DetailItem,
} from "@obsidion/mobile-ds"
import { useEngineReply } from "../../hooks/useEngineReply"
import { signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureTile, failureWords } from "../../logic/failure/failure"
import { fill, sentences } from "../../logic/fill/fill"
import { investFailureWords } from "../../logic/invest/invest"
import { amountText } from "../../logic/pay/pay"
import { atNode, paymentSince, sheetBeat, type EnginePayment } from "../../logic/payment/payment"
import type { Sends } from "../../logic/payment/sends"
import { addressTypo, isEthAddress, shortAddress } from "../../logic/withdraw/withdraw"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { Held, Wait } from "../PaySheet/PaySheet"
import { copy as payCopy } from "../PaySheet/PaySheet.copy"
import { copy } from "./InvestWithdrawSheet.copy"

/** How long the form holds still before the page prices it, as the web's sheet waits. */
const QUOTE_DELAY_MS = 400

/** The address and the amount the sheet opens with, as Try again on a failed withdrawal gives them. */
export interface InvestOpening {
  address: string
  amount: string
}

interface Props {
  engine: EngineClient
  /** The investing asset it withdraws, which the account holds some of. */
  line: EngineInvestLine
  opening?: InvestOpening
  /** No account is open: a form has nothing to withdraw from. */
  signedOut: boolean
  hidden: boolean
  /** iOS or Android ended the app's background time while the withdrawal ran. */
  paused: boolean
  sends: Sends
  onClose(): void
  /** The person confirmed the withdrawal, which the sheet now carries. */
  onConfirmed?(): void
  /** The person left the failure the sheet showed: by Close, Back, Done or confirming again. */
  onLeftFailure?(payment: EnginePayment | undefined): void
}

/**
 * Withdraw from Invest, as the web's Invest withdraw sheet: an Ethereum address and an amount of
 * the asset, priced by the page, then its review, the passkey, and the withdrawal on its way. The
 * address gets ETH. It goes through the pay sheet's queue (`Sends`), so it waits for the last
 * payment and asks the passkey only with the app in front. Its figures are the asset's, never
 * dollars, and Wallet's notice doesn't show it running, so the sheet stays until the page sends the
 * burn.
 */
export function InvestWithdrawSheet({
  engine,
  line,
  opening,
  signedOut,
  hidden,
  paused,
  sends,
  onClose,
  onConfirmed,
  onLeftFailure,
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
  const [address, setAddress] = useState((resumed ?? opening)?.address ?? "")
  const [amount, setAmount] = useState((resumed ?? opening)?.amount ?? "")
  const [maxed, setMaxed] = useState(false)
  const [step, setStep] = useState<"form" | "review">(mine ? "review" : "form")
  /** The price the person confirmed, which the withdrawal on its way shows. */
  const [reviewed, setReviewed] = useState<InvestWithdrawQuote>()
  const typed = address.trim()
  // The page checks the checksum once the address is whole, so a typed one asks nothing before.
  const ask = { id: line.id, address: isEthAddress(typed) ? typed : "", amount }
  const quoted = useEngineReply(engine, "quoteInvestWithdrawal", ask, undefined, QUOTE_DELAY_MS)
  const quote = quoted.value
  /**
   * The last price for any ask and the address it read, which the form shows while the next one is
   * priced.
   */
  const [last, setLast] = useState<{ address: string; quote: InvestWithdrawQuote }>()
  useEffect(() => {
    // A quote answers this render's ask only, so its address is this render's.
    if (quote) setLast({ address: ask.address, quote })
  }, [quote, ask.address])
  const shown = quote ?? last?.quote
  /** The page said the address in the field fails its checksum. */
  const checksumFailed = !!typed && last?.address === typed && !!last.quote.addressInvalid
  const max = shown?.max
  // While Max stands the withdrawal takes every unit it may.
  useEffect(() => {
    if (maxed && max !== undefined && max !== amount) setAmount(max)
  }, [maxed, max, amount])
  const ours = went ? paymentSince(payment, went.at) : undefined
  /** The run as this ask last saw it, kept should iOS end the page, which empties its Stores. */
  const [lastRun, setLastRun] = useState<EnginePayment>()
  useEffect(() => {
    if (ours) setLastRun(ours)
  }, [ours])
  const seen = ours ?? lastRun
  // Back drops the payment, and its failure with it.
  const failure = went && (refused ?? (seen?.step === "failed" ? seen.failure : undefined))
  // The page reads the price again after a refusal, so the review shows the new one.
  const { retry } = quoted
  useEffect(() => {
    if (refused) retry()
  }, [refused, retry])
  /** The network had the withdrawal's burn before it failed, so its funds may have moved. */
  const reached = !!failure && !!seen && atNode(seen)
  const working = !!went && !went.result
  const onItsWay = !!went && !failure && outcome?.kind === "sent"
  useEffect(() => {
    if (signedOut && !working && !onItsWay) onClose()
  }, [signedOut, working, onItsWay, onClose])

  /** What the account holds, absent while the eye hides it. */
  const held = hidden ? undefined : line.unitsText ?? webCopy.noFigure
  const priced = quote?.figures ? quote : undefined
  const typedFigure = `${amount} ${symbol}`
  const sentFigure = (reviewed ?? priced)?.amountText ?? typedFigure
  const what = fill(webCopy.summaryAmount, { amount: sentFigure })
  const cancel = () => {
    if (sends.cancel()) onClose()
  }
  const onConfirm = () => {
    if (!priced?.figures) return
    setReviewed(priced)
    onConfirmed?.()
    sends.pay({ method: "investWithdraw", params: { ...ask, reviewed: priced.figures } })
  }

  // A page that went away didn't say how the withdrawal ended, so its tile still may.
  const leaving = (act: () => void) => () => {
    if (failure && failure.code !== "wallet.lost") onLeftFailure?.(seen)
    act()
  }

  if (reached) {
    return (
      <Sheet onClose={leaving(onClose)}>
        <Unsure failure={failure} reports={engine.reports} onClose={leaving(onClose)} />
      </Sheet>
    )
  }
  if (onItsWay) {
    return (
      <Sheet onClose={onClose}>
        <OnItsWay symbol={symbol} receives={(reviewed ?? priced)?.receivesText} onDone={onClose} />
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
          payment={ours}
        />
        <NoteLine icon="info" label={copy.arrival} />
      </Sheet>
    )
  }

  if (step === "review") {
    const rowsOf = priced ?? reviewed
    return (
      <Sheet onClose={leaving(onClose)}>
        <SheetHead
          title={fill(copy.reviewTitle, { amount: rowsOf?.amountText ?? typedFigure })}
          onBack={leaving(() => {
            sends.clear()
            setStep("form")
          })}
          onClose={leaving(onClose)}
        />
        <DetailRows
          rows={[
            { label: webCopy.from, value: webCopy.invest },
            { label: webCopy.to, value: shortAddress(typed), spoken: typed },
            { label: webCopy.amount, value: signed(rowsOf?.amountText ?? webCopy.noFigure, "out") },
            ...priceRows(rowsOf),
          ]}
        />
        {/* A price read again after a refusal can find the withdrawal no longer fits. */}
        {quote?.problem && (
          <Text variant="caption" tone="bad">
            {problemWords(quote.problem, held, quote.limitText)}
          </Text>
        )}
        <NoteLine icon="info" label={copy.arrival} />
        {failure && (
          <FailureMessage
            failure={failure}
            reports={engine.reports}
            words={investFailureWords(
              failure,
              {
                quoteChanged: webCopy.requoted,
                overspent: problemWords({ kind: "overspent" }, held, shown?.limitText),
                overLimit: problemWords({ kind: "limit" }, held, shown?.limitText),
                failed: fill(copy.failed, { symbol }),
                nothingSent: copy.nothingSent,
              },
              fill(failureWords(failure, failureCopy), { tag: "" }),
            )}
            tone={failureTile(failure, failureCopy).tone}
          />
        )}
        {quoted.failure && (
          <FailureMessage failure={quoted.failure} reports={engine.reports} onRetry={retry} />
        )}
        <Button
          title={fill(webCopy.confirm, { symbol })}
          isDisabled={!priced}
          busy={!quote && !quoted.failure}
          onPress={leaving(onConfirm)}
        />
      </Sheet>
    )
  }

  // The last price's problem stands while the next is priced, so the words don't blink as it types.
  const problem = amount ? shown?.problem : undefined
  const pricing = isEthAddress(typed) && amount !== "" && !quote && !quoted.failure
  return (
    <Sheet onClose={onClose}>
      <SheetHead title={fill(webCopy.title, { symbol })} onClose={onClose} />
      <Field
        label={webCopy.address.label}
        placeholder={webCopy.address.placeholder}
        value={address}
        onChangeText={setAddress}
        autoCapitalize="none"
        autoCorrect={false}
        error={addressTypo(typed) || checksumFailed ? webCopy.address.invalid : undefined}
        trailing={
          address ? (
            <TextButton label={webCopy.address.clear} onPress={() => setAddress("")} />
          ) : (
            <TextButton
              label={webCopy.address.paste}
              onPress={() =>
                void Clipboard.getStringAsync().then((text) => setAddress(text.trim()))
              }
            />
          )
        }
      />
      <Field
        label={webCopy.amountLabel}
        aside={
          <Text
            variant="caption"
            tone="secondary"
            accessibilityLabel={hidden ? `${webCopy.available} ${payCopy.hiddenSpoken}` : undefined}
          >
            {webCopy.available} <Text variant="captionBold">{held ?? copy.hidden}</Text>
          </Text>
        }
        placeholder="0.00"
        keyboardType="decimal-pad"
        value={amount}
        onChangeText={(text) => {
          // Some decimal pads type a comma. One point, and no more places than the asset has.
          const next = amountText(text).replace(/,/g, ".")
          const [, places, extra] = next.split(".")
          if (extra !== undefined || (places?.length ?? 0) > line.decimals) return
          setMaxed(false)
          setAmount(next)
        }}
        error={problem && problemWords(problem, held, shown?.limitText)}
        trailing={
          <View style={styles.unit}>
            <Text variant="label" tone="secondary">
              {symbol}
            </Text>
            {max && <TextButton label={webCopy.max} onPress={() => setMaxed(true)} />}
          </View>
        }
      />
      {shown?.figures && <DetailRows rows={priceRows(shown)} />}
      <NoteLine icon="info" label={copy.arrival} />
      {quoted.failure && (
        <FailureMessage failure={quoted.failure} reports={engine.reports} onRetry={retry} />
      )}
      <Button
        title={webCopy.review}
        isDisabled={!priced}
        busy={pricing}
        onPress={() => setStep("review")}
      />
    </Sheet>
  )
}

/**
 * The fee and what the address gets, as the asset's figures. What the address gets takes no sign: it
 * leaves with the amount and never reaches the balance.
 */
const priceRows = (quote: InvestWithdrawQuote | undefined): DetailItem[] => [
  { label: webCopy.fee, value: signed(quote?.feeText ?? webCopy.noFigure, "out") },
  { label: webCopy.receives, value: quote?.receivesText ?? webCopy.noFigure },
]

/**
 * Why the amount can't go, as the web's sheet says it. `held` is what the account holds, absent
 * while the eye hides it, and `limit` the most one withdrawal takes.
 */
function problemWords(
  problem: InvestWithdrawProblem,
  held: string | undefined,
  limit: string | undefined,
): string {
  switch (problem.kind) {
    case "overspent":
      return held ? fill(webCopy.overspent, { available: held }) : payCopy.overspentHidden
    case "limit":
      return fill(webCopy.limit, { limit: limit ?? webCopy.noFigure })
    case "fee":
      return problem.feeText
        ? fill(webCopy.feeNotCovered, { fee: problem.feeText })
        : webCopy.feeOverAmount
    case "unquoted":
      return webCopy.unquoted
  }
}

/** The page sent the burn: the withdrawal is on its way to the address. */
function OnItsWay({
  symbol,
  receives,
  onDone,
}: {
  symbol: string
  receives?: string
  onDone(): void
}) {
  const title = fill(copy.onItsWay, { symbol })
  // VoiceOver's focus was on the wait, which is gone.
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(sentences(title, copy.arrival))
    haptic("success")
  }, [title])
  return (
    <>
      <SheetHead
        mark={<Disc icon="check" tone="good" size={size.waitMark} />}
        title={title}
        subtitle={copy.arrival}
        onClose={onDone}
      />
      {receives && <DetailRows rows={[{ label: webCopy.receives, value: receives }]} />}
      <Button title={copy.done} onPress={onDone} />
    </>
  )
}

/**
 * The withdrawal failed after the network had its burn, so its funds may have moved: Activity
 * shows where they went. The sheet offers no Try again, which could withdraw twice.
 */
function Unsure({
  failure,
  reports,
  onClose,
}: {
  failure: EngineFailure
  reports: EngineClient["reports"]
  onClose(): void
}) {
  useEffect(() => {
    haptic("failure")
  }, [])
  return (
    <>
      <SheetHead
        mark={<Disc icon="alert" tone="warn" size={size.waitMark} />}
        title={copy.reached.title}
        onClose={onClose}
      />
      <FailureMessage failure={failure} reports={reports} words={copy.reached.body} tone="warn" />
      <Button title={copy.done} onPress={onClose} />
    </>
  )
}

const styles = StyleSheet.create({
  unit: { flexDirection: "row", alignItems: "center", gap: space[8] },
})
