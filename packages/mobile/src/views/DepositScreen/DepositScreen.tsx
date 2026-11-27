import type { DepositOffer, DepositToken, EngineFailure } from "@obsidion/mobile-engine/protocol"
import * as Clipboard from "expo-clipboard"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { Animated, Easing, StyleSheet, View } from "react-native"
import {
  Button,
  Card,
  CoinIcon,
  DetailRows,
  GradientSpinner,
  Icon,
  Qr,
  radius,
  ScreenHeader,
  size,
  space,
  Text,
  usePalette,
  useReduceMotion,
  type DetailItem,
} from "@obsidion/mobile-ds"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import type { Connected } from "../../logic/l1Wallet/walletConnect"
import { fill } from "../../logic/fill/fill"
import { addressParts, depositView } from "../../logic/receive/receive"
import { DepositExit } from "../DepositExit/DepositExit"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { WalletDeposit, type FundingStep } from "../WalletDeposit/WalletDeposit"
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

type StepState = "done" | "now" | "next"

const DOT = 24

function Step({
  state,
  title,
  line,
  last,
}: {
  state: StepState
  title: string
  line?: string
  last?: boolean
}) {
  const { color } = usePalette()
  return (
    <View style={styles.step}>
      <View style={styles.rail}>
        {state === "done" ? (
          <View style={[styles.dot, { backgroundColor: color.good }]}>
            <Icon name="check" size={14} color={color.canvas} />
          </View>
        ) : (
          <View
            style={[
              styles.dot,
              styles.ring,
              { borderColor: state === "now" ? color.action : color.divider },
            ]}
          >
            {state === "now" && <Pulse />}
          </View>
        )}
        {!last && (
          <View
            style={[
              styles.line,
              { backgroundColor: state === "done" ? color.good : color.divider },
            ]}
          />
        )}
      </View>
      <View style={[styles.stepText, !last && styles.stepGap]}>
        <Text variant="label" tone={state === "next" ? "muted" : "primary"}>
          {title}
        </Text>
        {line && (
          <Text variant="caption" tone="secondary">
            {line}
          </Text>
        )}
      </View>
    </View>
  )
}

/** The dot inside the step in progress, growing and shrinking within its ring. */
function Pulse() {
  const { color } = usePalette()
  const still = useReduceMotion()
  const scale = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (still) return
    const grow = (toValue: number) =>
      Animated.timing(scale, {
        toValue,
        duration: 700,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      })
    const loop = Animated.loop(Animated.sequence([grow(1.6), grow(1)]))
    loop.start()
    return () => {
      loop.stop()
      scale.setValue(1)
    }
  }, [still, scale])
  return (
    <Animated.View
      style={[styles.pulse, { backgroundColor: color.action, transform: [{ scale }] }]}
    />
  )
}

/** Add money's deposit address for one token, and the deposit to it as it arrives. */
export function DepositScreen({ engine, token, wallet, to, onConnectWallet, onBack }: Props) {
  const [offer, setOffer] = useState<DepositOffer>()
  const [failure, setFailure] = useState<EngineFailure>()
  const [attempt, setAttempt] = useState(0)
  const [copied, setCopied] = useState(false)
  const [step, setStep] = useState<FundingStep>("amount")
  /** The wallet's send is confirmed: it shows arriving before the page reads it on L1. */
  const [sent, setSent] = useState(false)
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
  const read = depositView(copied, deposit)
  const view = sent && (read === "copy" || read === "waiting") ? "arriving" : read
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
    setCopied(true)
  }

  const showsAddress = view === "copy" || view === "waiting"
  const funding = !!wallet && showsAddress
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
      {!(funding && offer) && (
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
      {offer && wallet && funding && (
        <WalletDeposit
          engine={engine}
          token={token}
          offer={offer}
          wallet={wallet}
          to={to}
          step={step}
          onStep={setStep}
          onChangeWallet={onConnectWallet}
          onSent={() => setSent(true)}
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
              icon="copy"
              buttonStyle={copied ? "secondary" : "gradient"}
              title={copied ? copy.copyAgain : copy.copy}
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
            <Step state="done" title={copy.steps.received} />
            <Step
              state={view === "arriving" ? "now" : view === "added" ? "done" : "next"}
              title={view === "added" ? copy.steps.moved : copy.steps.moving}
              line={view === "arriving" ? fill(copy.minutesLeft, { minutes }) : undefined}
            />
            <Step state={view === "added" ? "done" : "next"} title={copy.steps.inWallet} last />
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
  step: { flexDirection: "row", gap: space[16] },
  rail: { width: DOT, alignItems: "center" },
  dot: {
    width: DOT,
    height: DOT,
    borderRadius: DOT / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  ring: { borderWidth: 2 },
  pulse: { width: 8, height: 8, borderRadius: 4 },
  line: { width: 2, flexGrow: 1, minHeight: space[8] },
  stepText: { flex: 1, gap: space[2], paddingTop: space[2] },
  stepGap: { paddingBottom: space[16] },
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
