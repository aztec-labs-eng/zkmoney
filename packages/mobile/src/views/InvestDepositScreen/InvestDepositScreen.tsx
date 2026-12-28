import addressCopy from "@obsidion/wallet-features/deposit/DepositAddressSheet/DepositAddressSheet.copy"
import sheetCopy from "@obsidion/wallet-features/deposit/InvestDepositSheet/InvestDepositSheet.copy"
import type {
  EngineFailure,
  EngineInvestLine,
  InvestDepositOffer,
} from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, useSyncExternalStore } from "react"
import { AccessibilityInfo, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Callout,
  Card,
  CoinIcon,
  DetailRows,
  GradientSpinner,
  Notice,
  Qr,
  radius,
  ScreenHeader,
  size,
  space,
  Text,
  usePalette,
  type DetailItem,
} from "@obsidion/mobile-ds"
import { useCopy } from "../../hooks/useCopy"
import { signed } from "../../logic/amount/amount"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import { investDepositStage } from "../../logic/invest/invest"
import { copy as receiveCopy } from "../../logic/receive/receive.copy"
import { AddressText } from "../DepositScreen/DepositScreen"
import { copy as depositCopy } from "../DepositScreen/DepositScreen.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { tryAgain } from "../FailureMessage/FailureMessage.copy"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./InvestDepositScreen.copy"

interface Props {
  engine: EngineClient
  /** The investing asset the deposit buys. */
  line: EngineInvestLine
  /** Back to the page it opened over: Invest, or Add money. */
  onBack(): void
  /** The tab the page opened over, which the button after the deposit names and opens. */
  tabName: string
  onTab(): void
  /** The test network a test build takes deposits on, named where Ethereum would be. */
  testNetwork?: string
  /** VoiceOver reads each step as one line that ends with where it stands. */
  spoken?: boolean
}

/** The codes whose own tile fits a deposit address. The other tiles are about a payment. */
const OWN_TILE = ["sponsorship.feesTooHigh", "sponsorship.paused", "wallet.notReady"]

/** Why no address came, or nothing when the tile for its code says it. */
const notCreated = ({ code, unreachable }: EngineFailure) =>
  unreachable ? depositCopy.notLoaded : OWN_TILE.includes(code) ? undefined : copy.notCreated

/**
 * An investing asset's deposit address, as the web's Invest deposit sheet hands it out, and the
 * deposit to it as it arrives in Invest. Where the asset wraps ETH, the address takes ETH.
 */
export function InvestDepositScreen({
  engine,
  line,
  onBack,
  tabName,
  onTab,
  testNetwork,
  spoken,
}: Props) {
  const [offer, setOffer] = useState<InvestDepositOffer>()
  const [failure, setFailure] = useState<EngineFailure>()
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState(false)
  const { copied: justCopied, copyText } = useCopy()
  const { color } = usePalette()
  // Subscribing makes the page watch L1 for the address's funds.
  const store = engine.store("investDeposit")
  const held = useSyncExternalStore(store.subscribe, store.get)

  useEffect(() => {
    let current = true
    void engine.request("investDeposit", { id: line.id }).then((reply) => {
      if (!current) return
      if (reply.ok) setOffer(reply.value)
      else setFailure(reply.failure)
    })
    return () => {
      current = false
    }
  }, [engine, line.id, attempt])

  const view = offer && held?.id === line.id ? held : undefined
  const stage = investDepositStage(copied, view)
  const coin = offer?.coin ?? line.coin?.symbol ?? line.symbol
  const network = testNetwork ?? depositCopy.ethereum
  /** The coin as the page's title names it: a test build's is worth nothing. */
  const symbol = testNetwork ? fill(receiveCopy.testToken, { symbol: coin }) : coin
  const minutes = offer ? String(offer.minutes) : ""
  const onRetry = () => {
    setFailure(undefined)
    setAttempt((n) => n + 1)
  }
  const title =
    stage === "added"
      ? fill(depositCopy.view.added.title, { credited: view?.arrived ?? "" })
      : stage === "copy"
      ? fill(depositCopy.view.copy.title, { symbol, network })
      : stage === "waiting"
      ? fill(depositCopy.view.waiting.title, { symbol })
      : stage === "limit"
      ? fill(depositCopy.view.stuck.title, { symbol })
      : fill(depositCopy.view.arriving.title, { symbol })
  const lead =
    stage === "added"
      ? copy.added
      : stage === "limit"
      ? fill(addressCopy.spotted.limit, { limit: offer?.max ?? "" })
      : stage === "arriving"
      ? fill(copy.arriving, { minutes })
      : depositCopy.view[stage].lead

  // VoiceOver hears the wait end too: the title says what to send, now there is an address for it.
  const address = view?.address
  useEffect(() => {
    if (address) AccessibilityInfo.announceForAccessibility(title)
  }, [address])

  const showsAddress = stage === "copy" || stage === "waiting"
  const details: DetailItem[] = !offer
    ? []
    : showsAddress
    ? [
        [depositCopy.arrivesIn, fill(depositCopy.minutes, { minutes })],
        [depositCopy.fee, signed(offer.fee, "out")],
        [sheetCopy.limits.max, offer.max],
      ]
    : view?.arrived
    ? [[depositCopy.youGot, signed(view.arrived, "in")]]
    : view?.arriving
    ? [[depositCopy.youGet, signed(view.arriving, "in")]]
    : []

  return (
    <>
      <ScreenHeader
        title={fill(copy.title, { coin })}
        backLabel={depositCopy.back}
        onBack={onBack}
      />
      <View style={styles.hero}>
        <CoinIcon symbol={coin} chain="ethereum" size={size.sheetAvatar} />
        <Text variant="heading" align="center">
          {title}
        </Text>
        <Text tone="secondary" align="center">
          {lead}
        </Text>
      </View>
      {failure?.code === "registration.pending" ? (
        // No fault to report: the account has no address to give yet.
        <Callout
          tone="neutral"
          title={copy.registering}
          announce
          actions={[{ title: tryAgain, onPress: onRetry }]}
        />
      ) : (
        failure && (
          <FailureMessage
            failure={failure}
            reports={engine.reports}
            words={notCreated(failure)}
            onRetry={onRetry}
          />
        )
      )}
      {!address && !failure && (
        <View style={styles.hero}>
          <GradientSpinner />
          <Announced tone="secondary" align="center">
            {addressCopy.title.creating}
          </Announced>
        </View>
      )}
      {address && showsAddress && testNetwork && (
        <Notice
          icon="info"
          tone="warn"
          title={receiveCopy.testWarning.title}
          body={fill(receiveCopy.testWarning.body, { network: testNetwork })}
        />
      )}
      {offer && address && showsAddress && (
        <Card padding={space[24]} style={styles.card}>
          <View style={[styles.qr, { backgroundColor: color.white }]}>
            <Qr value={address} size={size.qr} label={depositCopy.code} />
          </View>
          <AddressText address={address} />
          <Text variant="caption" tone="secondary" align="center">
            {coin === offer.symbol
              ? fill(copy.direct, { coin })
              : fill(copy.wrapped, { coin, symbol: offer.symbol })}
          </Text>
          <View style={styles.button}>
            <Button
              icon={justCopied ? "check" : "copy"}
              buttonStyle={copied ? "secondary" : "gradient"}
              title={
                justCopied ? depositCopy.copied : copied ? depositCopy.copyAgain : depositCopy.copy
              }
              onPress={() => void copyText("address", address).then((ok) => ok && setCopied(true))}
            />
          </View>
        </Card>
      )}
      {offer && !showsAddress && (
        <Card padding={space[24]} style={styles.card}>
          <View>
            <ProgressStep
              state="done"
              title={fill(depositCopy.steps.received, { network })}
              spoken={spoken}
            />
            <ProgressStep
              state={stage === "arriving" ? "now" : stage === "added" ? "done" : "next"}
              title={stage === "added" ? depositCopy.steps.moved : depositCopy.steps.moving}
              line={stage === "arriving" ? fill(depositCopy.minutesLeft, { minutes }) : undefined}
              spoken={spoken}
            />
            <ProgressStep
              state={stage === "added" ? "done" : "next"}
              title={copy.inInvest}
              last
              spoken={spoken}
            />
          </View>
          <View style={styles.button}>
            <Button title={fill(depositCopy.backTo, { tab: tabName })} onPress={onTab} />
          </View>
        </Card>
      )}
      {details.length > 0 && <DetailRows rows={details} />}
    </>
  )
}

const styles = StyleSheet.create({
  hero: { alignItems: "center", gap: space[8] },
  card: { gap: space[16] },
  qr: { alignSelf: "center", padding: space[8], borderRadius: radius[12] },
  button: { alignSelf: "stretch" },
})
