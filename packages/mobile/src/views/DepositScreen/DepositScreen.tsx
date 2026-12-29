import type { DepositOffer, DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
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
import { addressParts, depositView } from "../../logic/receive/receive"
import { copy as receiveCopy } from "../../logic/receive/receive.copy"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { tryAgain } from "../FailureMessage/FailureMessage.copy"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./DepositScreen.copy"

interface Props {
  engine: EngineClient
  token: DepositToken
  /** Back to Add money, where the token was picked. */
  onBack(): void
  /** The name of the tab Add money opened over, which the button after the deposit names. */
  tabName: string
  /** Back to that tab, once the deposit is on its way. */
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
  unreachable ? copy.notLoaded : OWN_TILE.includes(code) ? undefined : copy.notCreated

/** Add money's deposit address for one token, and the deposit to it as it arrives. */
export function DepositScreen({
  engine,
  token,
  onBack,
  tabName,
  onTab,
  testNetwork,
  spoken,
}: Props) {
  const [offer, setOffer] = useState<DepositOffer>()
  const [failure, setFailure] = useState<EngineFailure>()
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState(false)
  const { copied: justCopied, copyText } = useCopy()
  const { color } = usePalette()
  // Subscribing makes the page watch L1 for the address's funds.
  const store = engine.store("deposits")
  const deposits = useSyncExternalStore(store.subscribe, store.get)

  useEffect(() => {
    let current = true
    void engine.request("depositAddress", { token: token.address }).then((reply) => {
      if (!current) return
      if (reply.ok) setOffer(reply.value)
      else setFailure(reply.failure)
    })
    return () => {
      current = false
    }
  }, [engine, token.address, attempt])

  const deposit = offer && deposits?.records.find((r) => r.address === offer.address.toLowerCase())
  const view = depositView(copied, deposit)
  const minutes = offer ? String(offer.minutes) : ""
  const words = copy.view[view]
  const network = testNetwork ?? copy.ethereum
  const symbol = testNetwork ? fill(receiveCopy.testToken, { symbol: token.symbol }) : token.symbol
  const title =
    view === "added" && !deposit?.credited
      ? copy.addedNoFigure
      : fill(words.title, { symbol, network, credited: deposit?.credited ?? "" })
  // VoiceOver hears the wait end too: the title says what to send, now there is an address for it.
  const address = offer?.address
  useEffect(() => {
    if (address) AccessibilityInfo.announceForAccessibility(title)
  }, [address])
  const onRetry = () => {
    setFailure(undefined)
    setAttempt((n) => n + 1)
  }
  const onCopy = async () => {
    if (!offer) return
    if (await copyText("address", offer.address)) setCopied(true)
  }

  const showsAddress = view === "copy" || view === "waiting"
  const details: DetailItem[] = !offer
    ? []
    : showsAddress
    ? [
        [copy.arrivesIn, fill(copy.minutes, { minutes })],
        [copy.fee, signed(offer.fee, "out")],
        [copy.limits, fill(copy.limitsValue, { min: offer.min, max: offer.max })],
      ]
    : [
        ...(deposit?.sent ? [[copy.sent, deposit.sent] as const] : []),
        ...(deposit?.fee ? [[copy.fee, signed(deposit.fee, "out")] as const] : []),
        ...(deposit?.credited
          ? [
              [
                view === "added" ? copy.youGot : copy.youGet,
                signed(deposit.credited, "in"),
              ] as const,
            ]
          : []),
      ]

  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      <View style={styles.hero}>
        <CoinIcon symbol={token.symbol} chain="ethereum" size={size.sheetAvatar} />
        <Text variant="heading" align="center">
          {title}
        </Text>
        <Text tone="secondary" align="center">
          {fill(words.lead, { minutes })}
        </Text>
      </View>
      {failure?.code === "registration.pending" ? (
        // No fault to report: the account has no other address yet.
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
      {!offer && !failure && (
        <View style={styles.hero}>
          <GradientSpinner />
          <Announced tone="secondary" align="center">
            {copy.creating}
          </Announced>
        </View>
      )}
      {offer && showsAddress && testNetwork && (
        <Notice
          icon="info"
          tone="warn"
          title={receiveCopy.testWarning.title}
          body={fill(receiveCopy.testWarning.body, { network: testNetwork })}
        />
      )}
      {offer && showsAddress && (
        <Card padding={space[24]} style={styles.card}>
          <View style={[styles.qr, { backgroundColor: color.white }]}>
            <Qr value={offer.address} size={size.qr} label={copy.code} />
          </View>
          <AddressText address={offer.address} />
          <View style={styles.button}>
            <Button
              icon={justCopied ? "check" : "copy"}
              buttonStyle={copied ? "secondary" : "gradient"}
              title={justCopied ? copy.copied : copied ? copy.copyAgain : copy.copy}
              onPress={() => void onCopy()}
            />
          </View>
        </Card>
      )}
      {offer && !showsAddress && (
        <Card padding={space[24]} style={styles.card}>
          <View>
            <ProgressStep
              state="done"
              title={fill(copy.steps.received, { network })}
              spoken={spoken}
            />
            <ProgressStep
              state={view === "arriving" ? "now" : view === "added" ? "done" : "next"}
              title={view === "added" ? copy.steps.moved : copy.steps.moving}
              line={view === "arriving" ? fill(copy.minutesLeft, { minutes }) : undefined}
              spoken={spoken}
            />
            <ProgressStep
              state={view === "added" ? "done" : "next"}
              title={copy.steps.inWallet}
              last
              spoken={spoken}
            />
          </View>
          <View style={styles.button}>
            <Button title={fill(copy.backTo, { tab: tabName })} onPress={onTab} />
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

/** The address, its first and last characters standing out. */
export function AddressText({ address }: { address: string }) {
  const { head, middle, tail } = addressParts(address)
  return (
    <Text variant="caption" tone="secondary" align="center" selectable>
      <Text variant="captionBold">{head}</Text>
      {middle}
      <Text variant="captionBold">{tail}</Text>
    </Text>
  )
}
