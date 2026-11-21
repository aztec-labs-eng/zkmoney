import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState, type ReactNode } from "react"
import { AccessibilityInfo, Linking, Platform, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  Avatar,
  BrandLockup,
  Card,
  Disc,
  HintRow,
  LinkRow,
  ListRow,
  Notice,
  type NoticeProps,
  size,
  space,
  StatusPill,
  StepList,
  Text,
  themedStyles,
  type IconName,
  type Step,
} from "@obsidion/mobile-ds"
import {
  checklist,
  type ChecklistPage,
  type ChecklistStep,
  type WayInNotice,
  type WayInOption,
} from "../../logic/checklist/checklist"
import { debugText, failureWords } from "../../logic/failure/failure"
import type { SignInRoute } from "../../logic/passkey/passkey"
import type { SignIn } from "../../logic/signIn/signIn"
import { elapsed } from "../../logic/time/time"
import { wayIn, type WayIn } from "../../logic/wayIn/wayIn"
import { Debug } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy } from "./WayInScreen.copy"

const TERMS_URL = "https://docs.zk.money/terms"
const PRIVACY_URL = "https://docs.zk.money/privacy-policy"

/** The web wallet, where an account is created until the app can create one. */
const webWallet = (network: string | undefined) =>
  network === "mainnet" ? "https://wallet.zk.money" : "https://wallet.staging.zk.money"

interface Props {
  state: EngineState | undefined
  signIn: SignIn
  /** The @tag the phone remembers. */
  remembered?: string
  /** The app asks for the remembered account's passkey as soon as it can, and has not yet. */
  early: boolean
  /** The @tag the running sign-in asked for: the remembered account's, none for any passkey. */
  signingInAs?: string
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  /** Signs in the remembered account, with its passkey alone. */
  onSignIn(): void
  /** Signs in with any passkey of the domain. */
  onAnyPasskey(): void
}

/**
 * The way in as one checklist, from the launch to the first balance: the wallet starting, the
 * passkey, the account and its first read, with the time a long step has run. Nothing runs, and it
 * offers the ways in. It keeps the clock that times the steps, and a boot's last failure while the
 * page tries again, since each try reads as running.
 */
export function WayInScreen({
  state,
  signIn,
  remembered,
  early,
  signingInAs,
  dataStayed,
  route,
  onSignIn,
  onAnyPasskey,
}: Props) {
  const [now, setNow] = useState(Date.now)
  const live = wayIn(state, signIn, now)
  const [failedBoot, setFailedBoot] = useState<Pick<WayIn, "boot" | "bootFailure">>()
  if (
    (live.boot === "offline" || live.boot === "retrying") &&
    failedBoot?.bootFailure !== live.bootFailure
  ) {
    setFailedBoot({ boot: live.boot, ...(live.bootFailure && { bootFailure: live.bootFailure }) })
  }
  if (live.boot === "done" && failedBoot) setFailedBoot(undefined)
  const way = live.boot === "running" && failedBoot ? { ...live, ...failedBoot } : live
  // A sign-in that cleared another account's data keeps that step, done, until the next ask.
  const [cleared, setCleared] = useState(false)
  if (way.account === "clearing" && !cleared) setCleared(true)
  if (way.passkey === "asking" && cleared) setCleared(false)
  const page = checklist({
    way,
    remembered,
    early,
    signingInAs,
    opened: state?.account?.tag,
    cleared,
    dataStayed,
  })
  const ticking = page.kind === "steps"
  useEffect(() => {
    if (!ticking) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [ticking])
  return (
    <WayInPage
      page={page}
      route={route}
      network={state?.network}
      onSignIn={onSignIn}
      onAnyPasskey={onAnyPasskey}
    />
  )
}

interface PageProps {
  page: ChecklistPage
  route?: SignInRoute["kind"]
  /** The wallet's network, which picks the web wallet that creates an account. */
  network?: string
  onSignIn(): void
  onAnyPasskey(): void
}

/**
 * One state of the way in, as the checklist draws it. Its rows wait for the network, which the page's
 * first state names, since a sign-in runs on the page.
 */
export function WayInPage({ page, route, network, onSignIn, onAnyPasskey }: PageProps) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const device = copy.device(Platform.OS === "ios")
  const started = network !== undefined
  const ask = started ? route : undefined
  const header = (
    <View style={[styles.header, { top: insets.top + space[16] }]}>
      <BrandLockup />
    </View>
  )
  if (page.kind === "steps") {
    return (
      <View style={styles.screen}>
        {header}
        <View
          style={[
            styles.middle,
            { paddingTop: insets.top + size.wayInTop, paddingBottom: insets.bottom + space[24] },
          ]}
        >
          <Who tag={page.tag} lead={copy.leads[page.lead]} />
          <Card padding={space[20]}>
            <StepList steps={page.steps.map((step) => stepOf(step, page))} />
          </Card>
          {page.keepOpen && <StatusPill icon="info" label={copy.keepOpen} />}
        </View>
      </View>
    )
  }
  const options: Record<WayInOption, OptionProps> = {
    remembered: {
      mark: <Avatar name={page.tag ?? ""} size={size.optionMark} />,
      title: copy.options.remembered(page.tag ?? ""),
      line: copy.options.rememberedLine(device),
      onPress: ask && onSignIn,
    },
    another: {
      icon: "fingerprint",
      title: copy.options.another,
      line: copy.options.anotherLine(device),
      onPress: ask && onAnyPasskey,
    },
    logIn: {
      icon: "key",
      title: copy.options.logIn,
      line: copy.options.rememberedLine(device),
      onPress: ask && onAnyPasskey,
    },
    otherDevice: {
      icon: "scan",
      title: copy.options.otherDevice,
      line: copy.options.otherDeviceLine,
      onPress: ask && onAnyPasskey,
    },
    create: {
      icon: "person",
      title: copy.options.create,
      line: copy.options.createLine,
      hint: copy.options.createHint,
      onPress: started ? () => void Linking.openURL(webWallet(network)) : undefined,
    },
  }
  const note = !started
    ? undefined
    : route === "recorded"
    ? copy.testPasskey
    : route
    ? undefined
    : copy.unavailable
  return (
    <View style={styles.screen}>
      {header}
      <View style={[styles.bottom, { paddingBottom: insets.bottom + space[24] }]}>
        {page.tag ? (
          <Who tag={page.tag} />
        ) : (
          <View style={styles.words}>
            <Text variant="landing" accessibilityRole="header">
              {copy.title}
            </Text>
            <Text variant="lead" tone="secondary">
              {copy.lead}
            </Text>
          </View>
        )}
        {page.boot && <StatusPill icon="alert" tone="warn" label={copy.bootPill[page.boot]} />}
        {page.notice && <PageNotice notice={page.notice} device={device} />}
        <View style={styles.rows}>
          {page.options.map((option) => (
            <Option key={option} {...options[option]} />
          ))}
          {page.closed && (
            <HintRow
              label={copy.closedHint}
              action={copy.tryAgain}
              onPress={page.closed === "remembered" ? onSignIn : onAnyPasskey}
            />
          )}
        </View>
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
    </View>
  )
}

/** A step in the checklist's words: its label by state, its line, and its time once it runs long. */
function stepOf(step: ChecklistStep, page: Extract<ChecklistPage, { kind: "steps" }>): Step {
  const done = step.state === "done"
  const label =
    step.name === "find"
      ? done
        ? copy.steps.find.done(page.tag)
        : copy.steps.find.now
      : copy.steps[step.name][done ? "done" : "now"]
  const detail =
    step.note === "retrying" && page.bootFailure
      ? `${failureWords(page.bootFailure, failureCopy)} ${copy.notes.retrying}`
      : step.note && copy.notes[step.note]
  return {
    id: step.name,
    label,
    state: step.state,
    ...(detail && { detail }),
    ...(step.elapsedMs !== undefined && { aside: elapsed(step.elapsedMs) }),
  }
}

/** Who signs in: the remembered account's avatar and @tag, or a sign-in's title when unknown. */
function Who({ tag, lead }: { tag?: string; lead?: string }) {
  const styles = useStyles()
  return (
    <View style={styles.words}>
      {tag ? (
        <View
          style={styles.who}
          accessible
          accessibilityRole="header"
          accessibilityLabel={copy.welcomeBackTag(tag)}
        >
          <Avatar name={tag} size={size.greetingAvatar} />
          <View style={styles.whoWords}>
            <Text variant="stage" tone="secondary">
              {copy.welcomeBack}
            </Text>
            <Text variant="landing">@{tag}</Text>
          </View>
        </View>
      ) : (
        <Text variant="landing" accessibilityRole="header">
          {copy.signingIn}
        </Text>
      )}
      {lead && (
        <Announced variant="lead" tone="secondary">
          {lead}
        </Announced>
      )}
    </View>
  )
}

interface OptionProps {
  /** The remembered account's avatar, in the icon's place. */
  mark?: ReactNode
  icon?: IconName
  title: string
  line: string
  hint?: string
  /** Absent when this build cannot take it, or not yet: the row shows dimmed, with no chevron. */
  onPress?: () => void
}

/** A way in, as an option row: its mark, its name and a line. */
function Option({ mark, icon, title, line, hint, onPress }: OptionProps) {
  return (
    <ListRow
      leading={mark ?? <Disc icon={icon} shape="tile" size={size.optionMark} />}
      title={title}
      subtitle={line}
      accessibilityLabel={`${title}, ${line}`}
      accessibilityHint={hint}
      onPress={onPress}
      disabled={!onPress}
    />
  )
}

/**
 * Why the last sign-in failed, or what the last sign-out left behind. VoiceOver and TalkBack read it
 * out as it appears, since their focus was on the passkey sheet or the menu.
 */
function PageNotice({ notice, device }: { notice: WayInNotice; device: string }) {
  const { notices } = copy
  const { failure } = notice
  const shown = {
    noWallet: {
      icon: "alert",
      tone: "bad",
      title: notices.noWallet,
      body: failure.refusal?.message ?? notices.noWalletBody,
    },
    noPasskey: { icon: "key", title: notices.noPasskey(device), body: notices.noPasskeyBody },
    offline: { icon: "alert", tone: "warn", title: notices.offline, body: notices.offlineBody },
    failed: {
      icon: "alert",
      tone: "bad",
      title: notices.failed,
      body: failureWords(failure, failureCopy),
      debug: true,
    },
    dataStayed: {
      icon: "alert",
      tone: "warn",
      title: notices.dataStayed,
      body: notices.dataStayedBody,
      debug: true,
    },
  } satisfies Record<WayInNotice["kind"], NoticeProps & { debug?: true }>
  const { debug, ...props }: NoticeProps & { debug?: true } = shown[notice.kind]
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(`${props.title}. ${props.body}`)
  }, [props.title, props.body])
  return <Notice {...props}>{debug && <Debug text={debugText(failure)} />}</Notice>
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  header: { position: "absolute", left: space[16] },
  middle: { flex: 1, justifyContent: "center", paddingHorizontal: space[16], gap: space[24] },
  bottom: { flex: 1, justifyContent: "flex-end", paddingHorizontal: space[16], gap: space[24] },
  words: { gap: space[12] },
  who: { flexDirection: "row", alignItems: "center", gap: space[12] },
  whoWords: { flex: 1, gap: space[2] },
  rows: { gap: space[8] },
}))
