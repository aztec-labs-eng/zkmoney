import type { DepositOffer, DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import * as Haptics from "expo-haptics"
import { useEffect, useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Button,
  Card,
  CoinIcon,
  DetailRows,
  GradientSpinner,
  Qr,
  radius,
  ScreenHeader,
  size,
  space,
  Text,
  usePalette,
  type DetailItem,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { Connected } from "../../logic/l1Wallet/walletConnect"
import { fill } from "../../logic/fill/fill"
import { addressParts, depositView } from "../../logic/receive/receive"
import { DepositExit } from "../DepositExit/DepositExit"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { WalletDeposit, type FundingStep } from "../WalletDeposit/WalletDeposit"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { copy } from "./DepositScreen.copy"

interface Props {
  engine: EngineClient
  token: DepositToken
  /** The Ethereum wallet the app connected: it funds the address, and a stuck deposit recovers to it. */
  wallet?: Connected
  /** The account's name, where a deposit lands. */
  to?: string
  onConnectWallet(): void
  /** Back, and Back to wallet: the page sits over Wallet. */
  onBack(): void
}

const COPIED_MS = 2000

/** Add money's deposit address for one token, and the deposit to it as it arrives. */
export function DepositScreen({ engine, token, wallet, to, onConnectWallet, onBack }: Props) {
  const [offer, setOffer] = useState<DepositOffer>()
  const [failure, setFailure] = useState<EngineFailure>()
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState(false)
  const [step, setStep] = useState<FundingStep>("amount")
  const [amount, setAmount] = useState("")
  const [sendFailure, setSendFailure] = useState<EngineFailure>()
  const [justCopied, setJustCopied] = useState(false)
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

  useEffect(() => {
    if (!justCopied) return
    const timer = setTimeout(() => setJustCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [justCopied])

  const deposit = offer && deposits?.records.find((r) => r.address === offer.address.toLowerCase())
  const view = depositView(copied, deposit)
  const minutes = offer ? String(offer.minutes) : ""
  const words = copy.view[view]
  const title =
    view === "added" && !deposit?.credited
      ? copy.addedNoFigure
      : fill(words.title, { symbol: token.symbol, credited: deposit?.credited ?? "" })
  const lead =
    view === "stuck" && deposit?.exit
      ? deposit.exit.why
      : fill(words.lead, { minutes, amount: deposit?.sent ?? "", target: copy.yourWallet })
  const onCopy = async () => {
    if (!offer) return
    await Clipboard.setStringAsync(offer.address)
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success)
    setCopied(true)
    setJustCopied(true)
  }

  const showsAddress = view === "copy" || view === "waiting"
  const funding = !!wallet && !!offer?.send && showsAddress
  const exiting = view === "stuck" || view === "recovering" || view === "recovered"
  const details: DetailItem[] =
    !offer || funding
      ? []
      : showsAddress
      ? [
          [copy.arrivesIn, fill(copy.minutes, { minutes })],
          [copy.fee, offer.fee],
          [copy.limits, fill(copy.limitsValue, { min: offer.min, max: offer.max })],
        ]
      : [
          ...(deposit?.sent ? [[copy.sent, deposit.sent] as const] : []),
          ...(deposit?.fee ? [[copy.fee, deposit.fee] as const] : []),
          ...(deposit?.credited
            ? [[view === "added" ? copy.youGot : copy.youGet, deposit.credited] as const]
            : []),
        ]

  return (
    <>
      <ScreenHeader
        title={copy.title}
        backLabel={copy.back}
        onBack={funding && step === "review" ? () => setStep("amount") : onBack}
      />
      {offer && !funding && (
        <View style={styles.hero}>
          <CoinIcon symbol={token.symbol} chain="ethereum" size={size.sheetAvatar} />
          <Text variant="heading" align="center">
            {title}
          </Text>
          <Text tone="secondary" align="center">
            {lead}
          </Text>
        </View>
      )}
      {failure && (
        <FailureMessage
          failure={failure}
          reports={engine.reports}
          onRetry={() => {
            setFailure(undefined)
            setAttempt((n) => n + 1)
          }}
        />
      )}
      {!offer && !failure && (
        <View style={styles.hero}>
          <GradientSpinner />
        </View>
      )}
      {offer?.send && wallet && funding && (
        <WalletDeposit
          engine={engine}
          token={token}
          offer={{ ...offer, send: offer.send }}
          wallet={wallet}
          to={to}
          step={step}
          onStep={setStep}
          amount={amount}
          onAmount={setAmount}
          failure={sendFailure}
          onFailure={setSendFailure}
          onChangeWallet={onConnectWallet}
        />
      )}
      {offer && showsAddress && !funding && (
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
      {offer && deposit && exiting && (
        <DepositExit
          engine={engine}
          deposit={deposit}
          wallet={wallet?.address}
          onConnectWallet={onConnectWallet}
          onBack={onBack}
        />
      )}
      {offer && !showsAddress && !exiting && (
        <Card padding={space[24]} style={styles.card}>
          <View>
            <ProgressStep state="done" title={copy.steps.received} />
            <ProgressStep
              state={view === "arriving" ? "now" : view === "added" ? "done" : "next"}
              title={view === "added" ? copy.steps.moved : copy.steps.moving}
              line={view === "arriving" ? fill(copy.minutesLeft, { minutes }) : undefined}
            />
            <ProgressStep
              state={view === "added" ? "done" : "next"}
              title={copy.steps.inWallet}
              last
            />
          </View>
          <View style={styles.button}>
            <Button title={copy.backToWallet} onPress={onBack} />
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
function AddressText({ address }: { address: string }) {
  const { head, middle, tail } = addressParts(address)
  return (
    <Text variant="caption" tone="secondary" align="center" selectable>
      <Text variant="captionBold">{head}</Text>
      {middle}
      <Text variant="captionBold">{tail}</Text>
    </Text>
  )
}
