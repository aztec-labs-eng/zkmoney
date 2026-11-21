import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { AccessibilityInfo, Animated, Easing, Linking, ScrollView, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  Avatar,
  BrandLockup,
  Button,
  Dialog,
  Disc,
  GroupLabel,
  LinkRow,
  ListRow,
  ProgressBar,
  radius,
  size,
  space,
  StatusBadge,
  StatusPill,
  Text,
  TextButton,
  themedStyles,
  useReducedMotion,
} from "@obsidion/mobile-ds"
import { debugText, failureWords } from "../../logic/failure/failure"
import { landing, type LandingDialog, type LandingStatus } from "../../logic/landing/landing"
import type { SignInRoute } from "../../logic/passkey/passkey"
import type { SignIn } from "../../logic/signIn/signIn"
import { elapsed } from "../../logic/time/time"
import { wayIn } from "../../logic/wayIn/wayIn"
import { Debug } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy } from "./LandingScreen.copy"

const TERMS_URL = "https://docs.zk.money/terms"
const PRIVACY_URL = "https://docs.zk.money/privacy-policy"
/** How long each tip shows during a long first sync. */
const TIP_MS = 5_000

interface Props {
  state: EngineState | undefined
  signIn: SignIn
  /** The @tag the phone remembers. */
  remembered?: string
  /** The @tag of the account the running sign-in asked for, when it asked for the remembered one. */
  askedFor?: string
  /** The page took up the running sign-in's passkey answer. */
  answered?: boolean
  /** Why the app can't run the wallet, when it can't. */
  broken?: string
  /** Absent when this build cannot sign in, or cannot tell yet. */
  route?: SignInRoute["kind"]
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** Signs in the remembered account, or with any passkey on a first run. */
  onSignIn(): void
  /** Signs in with any passkey. */
  onAnotherPasskey(): void
  /** Asks again as the last sign-in asked. */
  onRetry(): void
  /** Opens where an account is created. Absent for a build whose network has none. */
  onCreate?(): void
  /** Takes down the dialog that says why the last sign-in failed. */
  onDismiss(): void
}

/** The clock, read again every second while `running`, for the waits the dialog counts. */
function useNow(running: boolean): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!running) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [running])
  return now
}

/**
 * The landing, from the first frame to the wallet: what zk.money does, the boot as a status line,
 * the remembered account's welcome card or a first run's buttons, and a dialog once the passkey
 * answers. The passkey waits for a tap, which works while the wallet boots.
 */
export function LandingScreen({
  state,
  signIn,
  remembered,
  askedFor,
  answered,
  broken,
  route,
  dataStayed,
  onSignIn,
  onAnotherPasskey,
  onRetry,
  onCreate,
  onDismiss,
}: Props) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const now = useNow(!!(state?.signIn || state?.account))
  const shown = landing(wayIn(state, signIn, now), {
    remembered,
    found: state?.account?.tag ?? askedFor,
    broken,
    answered,
  })
  const { tag, status, asking, dialog } = shown
  const off = !route || status?.kind === "broken"
  const unnamed = !state && !broken
  const note =
    route === "recorded" ? copy.testPasskey : route || unnamed ? undefined : copy.unavailable
  const logIn = (
    <Button
      title={asking ? copy.waitingPasskey : tag ? copy.logInAs(tag) : copy.logIn}
      buttonStyle={asking || (!tag && onCreate) ? "secondary" : "gradient"}
      busy={asking}
      isDisabled={off}
      onPress={onSignIn}
    />
  )
  return (
    <View style={styles.screen}>
      <ScrollView
        bounces={false}
        contentContainerStyle={[
          styles.page,
          { paddingTop: insets.top + space[16], paddingBottom: insets.bottom + space[24] },
        ]}
        accessibilityElementsHidden={!!dialog}
        importantForAccessibility={dialog ? "no-hide-descendants" : "auto"}
      >
        <BrandLockup />
        <View style={styles.hero}>
          <Text variant="landing" accessibilityRole="header">
            {copy.title}
          </Text>
          <Text variant="lead" tone="secondary">
            {copy.lead}
          </Text>
        </View>
        <View style={styles.features}>
          {copy.features.map(({ icon, title, body }) => (
            <ListRow
              key={title}
              leading={<Disc icon={icon} shape="tile" size={size.optionMark} />}
              title={title}
              subtitle={body}
            />
          ))}
        </View>
        <View style={styles.bottom}>
          {status && <StatusLine status={status} />}
          {dataStayed && (
            <View style={styles.centered}>
              <Announced tone="warn" align="center">
                {copy.dataStayed}
              </Announced>
              <Debug text={debugText(dataStayed)} />
            </View>
          )}
          {tag ? (
            <View style={styles.welcome}>
              <View
                style={styles.who}
                accessible
                accessibilityLabel={`${copy.welcomeBack}, @${tag}`}
              >
                <Avatar name={tag} size={size.welcomeAvatar} />
                <View style={styles.flex}>
                  <Text variant="caption" tone="secondary">
                    {copy.welcomeBack}
                  </Text>
                  <Text variant="heading">@{tag}</Text>
                </View>
              </View>
              {logIn}
              <View style={styles.links}>
                {!off && <TextButton label={copy.anotherPasskey} onPress={onAnotherPasskey} />}
                {onCreate && <TextButton label={copy.create} onPress={onCreate} />}
              </View>
            </View>
          ) : (
            <View style={styles.actions}>
              {onCreate && <Button title={copy.create} onPress={onCreate} />}
              {logIn}
            </View>
          )}
          {note && (
            <Text variant="fine" tone="secondary" align="center">
              {note}
            </Text>
          )}
          <LinkRow
            links={[
              { label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
              { label: copy.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
            ]}
          />
        </View>
      </ScrollView>
      {dialog && (
        <LandingDialogView
          dialog={dialog}
          tag={tag}
          onSignIn={onSignIn}
          onAnotherPasskey={onAnotherPasskey}
          onRetry={onRetry}
          onCreate={onCreate}
          onDismiss={onDismiss}
        />
      )}
    </View>
  )
}

/** The status line, which pulses while the wallet boots. VoiceOver reads out every other line. */
function StatusLine({ status }: { status: LandingStatus }) {
  const styles = useStyles()
  useEffect(() => {
    if (status.kind !== "booting")
      AccessibilityInfo.announceForAccessibility(copy.status[status.kind])
  }, [status.kind])
  switch (status.kind) {
    case "booting":
      return (
        <Pulsing>
          <StatusPill label={copy.status.booting} busy />
        </Pulsing>
      )
    case "offline":
      return <StatusPill label={copy.status.offline} icon="alert" tone="warn" />
    case "retrying":
      return (
        <View style={styles.centered}>
          <StatusPill label={copy.status.retrying} icon="alert" tone="warn" />
          <Debug text={debugText(status.failure)} />
        </View>
      )
    case "closed":
      return <StatusPill label={copy.status.closed} icon="info" />
    case "broken":
      return (
        <View style={styles.centered}>
          <StatusPill label={copy.status.broken} icon="alert" tone="bad" />
          <Debug text={status.detail} />
        </View>
      )
  }
}

function Pulsing({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion()
  const pulse = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (reduced) return
    const half = (toValue: number) =>
      Animated.timing(pulse, {
        toValue,
        duration: 800,
        easing: Easing.inOut(Easing.quad),
        useNativeDriver: true,
      })
    const loop = Animated.loop(Animated.sequence([half(0.45), half(1)]))
    loop.start()
    return () => {
      loop.stop()
      pulse.setValue(1)
    }
  }, [pulse, reduced])
  return <Animated.View style={{ opacity: pulse }}>{children}</Animated.View>
}

interface LandingDialogProps
  extends Pick<Props, "onSignIn" | "onAnotherPasskey" | "onRetry" | "onCreate" | "onDismiss"> {
  dialog: LandingDialog
  tag?: string
}

/**
 * The dialog over the landing. Each kind returns the same `Dialog`, so it stays mounted, and scales
 * in once, while the sign-in goes from checking the passkey to reading the first balance.
 */
function LandingDialogView({
  dialog,
  tag,
  onSignIn,
  onAnotherPasskey,
  onRetry,
  onCreate,
  onDismiss,
}: LandingDialogProps) {
  const styles = useStyles()
  switch (dialog.kind) {
    case "checking": {
      const stalled =
        dialog.stall &&
        {
          slow: copy.checking.slow,
          offline: copy.status.offline,
          retrying: copy.status.retrying,
        }[dialog.stall]
      return (
        <Dialog
          title={copy.checking.title}
          busy
          aside={dialog.elapsedMs === undefined ? undefined : elapsed(dialog.elapsedMs)}
        >
          {stalled && <Text tone="secondary">{stalled}</Text>}
          <View style={styles.gap8}>
            <ProgressBar
              value={dialog.progress}
              tone={dialog.stall ? "warn" : "action"}
              label={copy.checking.title}
            />
          </View>
        </Dialog>
      )
    }
    case "found": {
      const step = copy.found.steps[dialog.step]
      return (
        <Dialog title={copy.found.title}>
          {dialog.tag && (
            <View
              style={styles.found}
              accessible
              accessibilityLabel={`@${dialog.tag}, ${copy.found.where}, ${copy.found.badge}`}
            >
              <Avatar name={dialog.tag} size={size.foundAvatar} />
              <View style={styles.flex}>
                <Text variant="label">@{dialog.tag}</Text>
                <Text variant="caption" tone="secondary">
                  {copy.found.where}
                </Text>
              </View>
              <StatusBadge label={copy.found.badge} tone="paid" icon="check" />
            </View>
          )}
          <View style={styles.gap8}>
            <ProgressBar
              value={dialog.progress}
              indeterminate={dialog.step === "reading"}
              label={step}
            />
            <View style={styles.row}>
              <Text variant="caption" tone="secondary" style={styles.flex}>
                {step}
              </Text>
              {dialog.elapsedMs !== undefined && (
                <Text variant="caption" tone="secondary">
                  {elapsed(dialog.elapsedMs)}
                </Text>
              )}
            </View>
          </View>
          {dialog.long && <Tips />}
          {dialog.long && (
            <Text variant="caption" tone="secondary">
              {copy.found.longWait}
            </Text>
          )}
        </Dialog>
      )
    }
    case "noWallet":
      return (
        <Dialog title={copy.noWallet} onClose={onDismiss}>
          <Text tone="secondary">{failureWords(dialog.failure, failureCopy)}</Text>
          <View style={styles.gap12}>
            <Button title={copy.tryAgain} onPress={onAnotherPasskey} />
            {tag ? (
              <Button buttonStyle="secondary" title={copy.logInAs(tag)} onPress={onSignIn} />
            ) : (
              onCreate && <Button buttonStyle="secondary" title={copy.create} onPress={onCreate} />
            )}
          </View>
        </Dialog>
      )
    case "noPasskey":
      return (
        <Dialog title={copy.noPasskey.title} onClose={onDismiss}>
          <Text tone="secondary">{copy.noPasskey.body}</Text>
          <View style={styles.gap12}>
            {onCreate && <Button title={copy.create} onPress={onCreate} />}
            <Button
              buttonStyle={onCreate ? "secondary" : "gradient"}
              title={copy.noPasskey.otherDevice}
              onPress={onAnotherPasskey}
            />
          </View>
        </Dialog>
      )
    case "offline":
      return (
        <Dialog title={copy.offline.title} onClose={onDismiss}>
          <Text tone="secondary">{copy.offline.body}</Text>
          <Button title={copy.tryAgain} onPress={onRetry} />
        </Dialog>
      )
    case "failed":
      return (
        <Dialog title={copy.failed} onClose={onDismiss}>
          <View style={styles.gap4}>
            <Text tone="secondary">{failureWords(dialog.failure, failureCopy)}</Text>
            <Debug text={debugText(dialog.failure)} />
          </View>
          <Button title={copy.tryAgain} onPress={onRetry} />
        </Dialog>
      )
  }
}

/** The tips that turn during a long first sync, every few seconds, with a dot for each. */
function Tips() {
  const styles = useStyles()
  const reduced = useReducedMotion()
  const [shown, setShown] = useState(0)
  const fade = useRef(new Animated.Value(1)).current
  useEffect(() => {
    const next = () => setShown((tip) => (tip + 1) % copy.tips.length)
    const to = (toValue: number) =>
      Animated.timing(fade, { toValue, duration: 200, useNativeDriver: true })
    const timer = setInterval(() => {
      if (reduced) return next()
      to(0).start(() => {
        next()
        to(1).start()
      })
    }, TIP_MS)
    return () => clearInterval(timer)
  }, [fade, reduced])
  const tip = copy.tips[shown]!
  return (
    <View
      style={styles.tip}
      accessible
      accessibilityLabel={`${copy.whileYouWait}, ${tip.title}. ${tip.body}`}
    >
      <GroupLabel>{copy.whileYouWait}</GroupLabel>
      {/* Every tip in one cell, so the card keeps the tallest's height as they turn. */}
      <View style={styles.tips}>
        {copy.tips.map(({ title, body }, i) => (
          <Animated.View
            key={title}
            style={[styles.tipText, i > 0 && styles.stacked, { opacity: i === shown ? fade : 0 }]}
          >
            <Text variant="heading">{title}</Text>
            <Text tone="secondary">{body}</Text>
          </Animated.View>
        ))}
      </View>
      <View style={styles.dots}>
        {copy.tips.map(({ title }, i) => (
          <View key={title} style={[styles.dot, i === shown && styles.dotOn]} />
        ))}
      </View>
    </View>
  )
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas },
  page: { flexGrow: 1, paddingHorizontal: space[16] },
  hero: { gap: space[8], paddingTop: space[40] },
  features: { gap: space[8], paddingTop: space[24] },
  bottom: { flexGrow: 1, justifyContent: "flex-end", gap: space[16], paddingTop: space[24] },
  centered: { alignItems: "center", gap: space[4] },
  welcome: {
    gap: space[12],
    padding: space[16],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  who: { flexDirection: "row", alignItems: "center", gap: space[12] },
  flex: { flex: 1 },
  links: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: space[8] },
  actions: { gap: space[12] },
  found: {
    flexDirection: "row",
    alignItems: "center",
    gap: space[12],
    padding: space[12],
    borderRadius: radius[16],
    backgroundColor: color.tile,
  },
  row: { flexDirection: "row", alignItems: "center", gap: space[12] },
  gap4: { gap: space[4] },
  gap8: { gap: space[8] },
  gap12: { gap: space[12] },
  tip: { gap: space[6], padding: space[16], borderRadius: radius[16], backgroundColor: color.tile },
  tips: { flexDirection: "row" },
  tipText: { width: "100%", gap: space[6] },
  stacked: { marginLeft: "-100%" },
  dots: { flexDirection: "row", gap: space[6], paddingTop: space[6] },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.full,
    backgroundColor: color.control,
  },
  dotOn: { backgroundColor: color.textPrimary },
}))
