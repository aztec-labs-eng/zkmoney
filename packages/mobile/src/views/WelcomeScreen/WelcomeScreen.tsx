import type { EngineFailure } from "@obsidion/mobile-engine/protocol"
import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  AccessibilityInfo,
  Alert,
  Animated,
  BackHandler,
  Linking,
  ScrollView,
  StyleSheet,
  View,
  type ViewInstance,
} from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  Backdrop,
  BrandTile,
  Button,
  Card,
  Disc,
  Divider,
  GradientSpinner,
  keepTagsWhole,
  LinkRow,
  ListRow,
  motion,
  RoundButton,
  size,
  space,
  Text,
  TextButton,
  themedStyles,
} from "@obsidion/mobile-ds"
import { DEMO_ENTRY } from "../../logic/demo/demoEntry"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import { debugText } from "../../logic/failure/failure"
import { fill } from "../../logic/fill/fill"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import type { RouteNote, SignInRoute } from "../../logic/passkey/passkey"
import type { Reports } from "../../logic/report/report"
import type { KeptMissed, Welcome } from "../../logic/walletFirst/walletFirst"
import { AccountRow } from "../AccountRow/AccountRow"
import { DemoHold } from "../DemoHold/DemoHold"
import { Debug, FailureMessage } from "../FailureMessage/FailureMessage"
import { ReportAction } from "../ReportAction/ReportAction"
import { phoneKeyIcon } from "../SecondKeySheet/SecondKeySheet"
import { copy } from "../WayInSheet/WayInSheet.copy"
import { WayInNotice } from "../WayInNotice/WayInNotice"

interface Props {
  welcome: Welcome
  /** The failures the person reported, for Report under a failure the welcome shows. */
  reports: Reports
  /** Absent when this build cannot sign in, and before the page names its network. */
  route?: SignInRoute["kind"]
  /** The line under the buttons on how this build signs in. `unavailable` turns them off too. */
  routeNote?: RouteNote
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** The build shows the multi-passkey flow, where a key's add may move an account's money. */
  multiPasskey: boolean
  /** The @tag of the account a key's add runs on: Remove waits for it to end. */
  addRunsOn?: string
  /**
   * The remembered accounts whose phone key logs in, by @tag, and how the phone checks its owner,
   * which names the option. Only with the multi-passkey flow.
   */
  phoneKeys?: { tags: readonly string[]; method: UnlockMethod["kind"] }
  /** Starts the sign-up, or goes on from where the last try stopped. */
  onCreate(): void
  /** Logs in as the remembered account, with its passkey. */
  onLogIn(): void
  /** Asks Face ID or a fingerprint again for the account the phone kept. */
  onUnlock(): void
  /** Logs in with any passkey of the domain, another device's included. */
  onAnotherPasskey(): void
  /** Leaves a one-account Welcome back for the first run's Log in and Create an account. */
  onElsewhere(): void
  /** Goes back to Welcome back from the first run the person chose there. */
  onBack(): void
  /** Opens a remembered account: with Face ID for the one the phone kept, else with its passkey. */
  onOpen(tag: string): void
  /** Removes a remembered account from the phone, once the person said yes. */
  onRemove(tag: string): void
  /** Logs in as a remembered account with its phone key, behind Face ID or a fingerprint. */
  onPhoneKey(tag: string): void
  /** Opens the demo, from the hold on the title. */
  onDemo?(): void
}

/** Says that the key's add on `tag`'s account holds what the person asked for until it ends. */
export const alertAddRuns = (tag: string) =>
  Alert.alert(fill(copy.addRuns.title, { tag }), fill(copy.addRuns.body, { tag }), [
    { text: copy.addRuns.ok },
  ])

/** The welcome carries on from the launch screen once a launch. Any later one shows at once. */
let launched = false

/** The brand tile only decorates: the title says whose welcome it is. */
const DECORATIVE = {
  accessibilityElementsHidden: true,
  importantForAccessibility: "no-hide-descendants" as const,
}

/**
 * The first screen of a phone nobody is signed in on, in place of the shell, until the passkey or
 * Face ID answers: the brand tile, then the first run's Create an account and Log in, Welcome back
 * with the remembered account's, or Choose an account. The button the app asks the phone for spins.
 * At launch, the launch screen's tile rises into place as the words and buttons fade in, and with
 * Reduce Motion it fades into place. Until the page names its network, which says whether this
 * build can sign in, the tile stays where the launch screen drew it.
 */
export function WelcomeScreen({
  welcome,
  reports,
  route,
  routeNote,
  dataStayed,
  multiPasskey,
  addRunsOn,
  phoneKeys,
  onCreate,
  onLogIn,
  onUnlock,
  onAnotherPasskey,
  onElsewhere,
  onBack,
  onOpen,
  onRemove,
  onPhoneKey,
  onDemo,
}: Props) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const { ready, asking, closed, failure, signUp, trouble } = welcome
  const entrance = useEntrance(ready)
  /** The account whose Remove a swipe shows. */
  const [swiped, setSwiped] = useState<string>()
  const back = welcome.kind === "firstRun" && !!welcome.back
  useEffect(() => {
    if (!back) return
    const handler = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack()
      return true
    })
    return () => handler.remove()
  }, [back, onBack])
  // Before the page names its network the actions take no tap, and Log in may already spin for the
  // launch's ask, so only a build the page says cannot sign in turns them off.
  const off = routeNote === "unavailable"
  const note = routeNote && copy[routeNote]
  const remove = (tag: string) => {
    if (addRunsOn !== undefined) {
      setSwiped(undefined)
      return alertAddRuns(addRunsOn)
    }
    const body = multiPasskey ? copy.remove.bodySecondKey : copy.remove.body
    Alert.alert(fill(copy.remove.title, { tag }), fill(body, { tag }), [
      { text: copy.remove.cancel, style: "cancel", onPress: () => setSwiped(undefined) },
      {
        text: copy.remove.confirm,
        style: "destructive",
        onPress: () => {
          setSwiped(undefined)
          onRemove(tag)
        },
      },
    ])
  }
  const unlockLine = (unlock: KeptMissed) =>
    unlock.kind === "cancelled"
      ? copy.unlockLine[unlock.method]
      : unlock.kind === "stopped"
      ? copy.stoppedLine
      : copy.relearnLine[unlock.method]
  // While the app asks the phone, or before the welcome is ready, its actions and links take no tap.
  // "none" makes a native view and "auto" lets it flatten, so the actions view and every links row
  // keep collapsable={false}: Android loses a view that flattens just after it mounts and later
  // comes back, then crashes when it unmounts (react/react-native#60018).
  const taps = asking || !ready ? "none" : "auto"
  const asks = (kind: NonNullable<typeof asking>["kind"], tag?: string) =>
    asking?.kind === kind &&
    (tag === undefined ||
      ((asking.kind === "account" || asking.kind === "phoneKey") && asking.tag === tag))
  /** How the phone checks its owner, when `tag`'s phone key logs in. */
  const phoneKeyOf = (tag: string) => (phoneKeys?.tags.includes(tag) ? phoneKeys.method : undefined)
  // A link that asks the phone spins in the links' place.
  const linked = (ways: ReactNode) => (
    <View style={styles.row} pointerEvents={taps} collapsable={false}>
      {asks("anyPasskey") || asks("signUp") ? <GradientSpinner size={size.menuIcon} /> : ways}
    </View>
  )
  // A failed sign-up's button offers to try again, and keeps saying so while the next try runs.
  const [retry, setRetry] = useState(false)
  if (!asks("signUp") && retry !== !!signUp) setRetry(!!signUp)
  let account: string | undefined
  let title: string
  let lead: string
  let actions: ReactNode
  let links: ReactNode
  switch (welcome.kind) {
    case "firstRun":
      title = copy.title
      lead = copy.lead
      actions = (
        <View style={styles.buttons}>
          <Button
            title={retry ? copy.tryAgain : copy.create}
            busy={asks("signUp")}
            isDisabled={!ready || off || route === "recorded"}
            onPress={onCreate}
          />
          <Button
            buttonStyle="secondary"
            title={copy.logIn}
            busy={asks("anyPasskey")}
            isDisabled={!ready || off || welcome.held}
            onPress={onAnotherPasskey}
          />
        </View>
      )
      links = (
        <View style={styles.row} collapsable={false}>
          <LinkRow
            links={[
              { label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
              { label: copy.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
            ]}
          />
        </View>
      )
      break
    case "welcomeBack": {
      const { tag, unlock, registering } = welcome
      const again = unlock?.kind === "cancelled" || unlock?.kind === "stopped"
      const logIn = (
        <Button
          buttonStyle={again ? "secondary" : "gradient"}
          title={fill(copy.logInAs, { tag })}
          busy={asks("account", tag)}
          isDisabled={!ready || off}
          onPress={onLogIn}
        />
      )
      // While a kept account's Face ID missed, the welcome offers no phone key for it.
      const phoneKey = !unlock && phoneKeyOf(tag)
      account = tag
      title = fill(copy.welcomeBack, { tag })
      lead = unlock ? unlockLine(unlock) : copy.logInLine
      actions = (
        <View style={styles.buttons}>
          {asking?.kind === "unlock" ? (
            <Button title={copy.unlock[asking.method]} busy onPress={onUnlock} />
          ) : again ? (
            <>
              <Button
                title={unlock.kind === "stopped" ? copy.tryAgain : copy.unlock[unlock.method]}
                isDisabled={!ready}
                onPress={onUnlock}
              />
              {logIn}
            </>
          ) : (
            <>
              {logIn}
              {phoneKey && (
                <Button
                  buttonStyle="secondary"
                  title={copy.phoneKey.logIn[phoneKey]}
                  busy={asks("phoneKey", tag)}
                  isDisabled={!ready || off}
                  onPress={() => onPhoneKey(tag)}
                />
              )}
            </>
          )}
        </View>
      )
      links = linked(
        registering ? (
          <TextButton label={copy.anotherPasskey} onPress={onAnotherPasskey} />
        ) : (
          <TextButton label={copy.accounts.another} onPress={onElsewhere} />
        ),
      )
      break
    }
    case "accounts": {
      const { tags, unlock } = welcome
      title = copy.accounts.title
      lead = unlock ? unlockLine(unlock) : copy.accounts.line
      actions = (
        <Card style={styles.list}>
          {tags.map((tag, at) => {
            // While the kept account's Face ID missed, its row offers no phone key.
            const phoneKey = !(at === 0 && unlock) && phoneKeyOf(tag)
            return (
              <View key={tag}>
                {at > 0 && <Divider />}
                <AccountRow
                  tag={tag}
                  open={swiped === tag}
                  busy={asks("account", tag) || (at === 0 && asks("unlock"))}
                  onOpen={() => {
                    setSwiped(undefined)
                    if (ready && !off && !asking) onOpen(tag)
                  }}
                  onSwipe={(open) => setSwiped(open ? tag : undefined)}
                  onRemove={() => ready && !asking && remove(tag)}
                />
                {phoneKey && (
                  <ListRow
                    size="large"
                    leading={
                      asks("phoneKey", tag) ? (
                        <GradientSpinner size={size.optionMark} />
                      ) : (
                        <Disc
                          icon={phoneKeyIcon(phoneKey)}
                          shape="tile"
                          tone="control"
                          size={size.optionMark}
                        />
                      )
                    }
                    title={copy.phoneKey.logIn[phoneKey]}
                    subtitle={copy.phoneKey.name}
                    accessibilityLabel={fill(copy.phoneKey.logInAs[phoneKey], { tag })}
                    onPress={() => {
                      setSwiped(undefined)
                      if (ready && !off && !asking) onPhoneKey(tag)
                    }}
                  />
                )}
              </View>
            )
          })}
        </Card>
      )
      links = linked(
        <>
          <TextButton label={copy.accounts.another} onPress={onAnotherPasskey} />
          <TextButton label={copy.create} onPress={onCreate} />
        </>,
      )
      break
    }
  }
  const lines = ready && [
    trouble && <WayInNotice key="trouble" notice={trouble} reports={reports} />,
    closed && (
      <Text key="closed" variant="caption" tone="secondary" align="center">
        {copy.closed}
      </Text>
    ),
    failure && (
      <FailureMessage key="failure" failure={failure} reports={reports} style={styles.centered} />
    ),
    signUp &&
      (signUp.kind === "failed" || signUp.kind === "saved" ? (
        <SignUpFailed
          key="signUp"
          words={signUp.kind === "saved" ? copy.signUpSaved : copy.signUpFailed}
          failure={signUp.failure}
          reports={reports}
        />
      ) : (
        <FailureMessage
          key="signUp"
          failure={signUp.failure}
          reports={reports}
          style={styles.centered}
        />
      )),
    !failure && !signUp && dataStayed && (
      <View key="dataStayed" style={styles.centered}>
        <Announced tone="warn" align="center">
          {copy.dataStayed}
        </Announced>
        <Debug text={debugText(dataStayed)} />
        <ReportAction failure={dataStayed} title={copy.dataStayed} reports={reports} />
      </View>
    ),
    note && (
      <Text key="note" variant="fine" tone="secondary" align="center">
        {note}
      </Text>
    ),
    onDemo && DEMO_ENTRY.kind === "link" && (
      <View key="demo" style={styles.row}>
        <TextButton label={copy.demo} onPress={onDemo} />
      </View>
    ),
  ]
  const said = lines && lines.some(Boolean)
  const hidden = entrance.rising && { pointerEvents: "none" as const, ...DECORATIVE }
  return (
    <View ref={entrance.root} style={styles.screen}>
      <Backdrop />
      <ScrollView
        bounces={false}
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top }]}
      >
        <View style={styles.middle}>
          <View ref={entrance.slot} style={styles.tile} {...DECORATIVE}>
            <Animated.View style={{ opacity: entrance.landed }}>
              <BrandTile size={size.launchTile} account={account} />
            </Animated.View>
          </View>
          <Animated.View style={[styles.words, { opacity: entrance.shown }]} {...hidden}>
            <DemoHold onDemo={onDemo}>
              <Text
                variant="landing"
                align="center"
                accessibilityRole="header"
                accessibilityLabel={title}
              >
                {keepTagsWhole(title)}
              </Text>
            </DemoHold>
            <Text variant="lead" tone="lead" align="center" style={styles.lead}>
              {lead}
            </Text>
          </Animated.View>
        </View>
        <Animated.View style={{ opacity: entrance.shown }} {...hidden}>
          <View pointerEvents={taps} collapsable={false}>
            {actions}
          </View>
          <View
            style={[
              styles.foot,
              said && styles.said,
              { paddingBottom: Math.max(insets.bottom + space[8], space[16]) },
            ]}
          >
            {lines}
            {links}
          </View>
        </Animated.View>
      </ScrollView>
      {back && (
        <Animated.View
          style={[styles.back, { top: insets.top + space[8], opacity: entrance.shown }]}
          {...hidden}
        >
          <RoundButton
            icon="chevron-left"
            iconSize={18}
            size={size.sheetButton}
            label={copy.back}
            onPress={onBack}
          />
        </Animated.View>
      )}
      {entrance.rising && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.launch,
            {
              opacity: Animated.subtract(1, entrance.landed),
              transform: [{ translateY: entrance.rise }],
            },
          ]}
          {...DECORATIVE}
        >
          <View>
            <BrandTile size={size.launchTile} />
            {account && (
              // The launch screen's tile has no badge, so the account's fades in with the words.
              <Animated.View style={[styles.badged, { opacity: entrance.shown }]}>
                <BrandTile size={size.launchTile} account={account} />
              </Animated.View>
            )}
          </View>
        </Animated.View>
      )}
    </View>
  )
}

/** A sign-up that failed, in the app's words, with Report: the passkey made it, or none did. */
function SignUpFailed({
  words,
  failure,
  reports,
}: {
  words: string
  failure: EngineFailure
  reports: Reports
}) {
  const styles = useStyles()
  return (
    <View style={styles.centered}>
      <Announced tone="bad" align="center">
        {words}
      </Announced>
      <Debug text={debugText(failure)} />
      <ReportAction failure={failure} title={words} reports={reports} />
    </View>
  )
}

/**
 * The launch's entrance: a tile where the launch screen drew it, at the screen's center, rises to
 * the tile in the layout once the welcome is `ready`, as the words and buttons fade in. With
 * Reduce Motion it fades out where it stood as the tile in the layout fades in. A welcome after the
 * launch's shows at once.
 */
function useEntrance(ready: boolean) {
  const [rising, setRising] = useState(!launched)
  const root = useRef<ViewInstance>(null)
  const slot = useRef<ViewInstance>(null)
  const rise = useRef(new Animated.Value(0)).current
  const landed = useRef(new Animated.Value(rising ? 0 : 1)).current
  const shown = useRef(new Animated.Value(rising ? 0 : 1)).current
  const started = useRef(false)
  useEffect(() => {
    launched = true
  }, [])
  useEffect(() => {
    if (!rising || !ready || started.current) return
    started.current = true
    const done = () => {
      landed.setValue(1)
      shown.setValue(1)
      setRising(false)
    }
    const host = root.current
    if (!host || !slot.current) return done()
    slot.current.measureLayout(
      host,
      (_x, top, _width, side) =>
        host.measure((_left, _top, _w, height) => {
          void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
            const to = (value: Animated.Value, toValue: number) =>
              Animated.timing(value, { toValue, duration: motion.crossFade, useNativeDriver: true })
            const tile = reduce ? to(landed, 1) : to(rise, top + side / 2 - height / 2)
            Animated.parallel([tile, to(shown, 1)]).start(done)
          })
        }),
      done,
    )
  }, [rising, ready, rise, landed, shown])
  return { root, slot, rise, landed, shown, rising }
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas },
  scroll: { flexGrow: 1 },
  middle: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: space[32],
    paddingHorizontal: space[32],
    paddingVertical: space[24],
  },
  tile: { width: size.launchTile, height: size.launchTile },
  words: { alignItems: "center", gap: space[12] },
  lead: { maxWidth: size.readable },
  buttons: {
    minHeight: size.welcomeActions,
    justifyContent: "flex-end",
    gap: space[12],
    paddingHorizontal: space[16],
  },
  list: { marginHorizontal: space[16], paddingVertical: space[4], paddingHorizontal: space[8] },
  foot: {
    minHeight: size.welcomeFoot,
    gap: space[16],
    paddingHorizontal: space[16],
    paddingTop: space[24],
  },
  said: { paddingTop: space[16] },
  row: { flexDirection: "row", justifyContent: "center", flexWrap: "wrap", gap: space[12] },
  centered: { alignItems: "center", gap: space[4] },
  back: { position: "absolute", left: space[16] },
  launch: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  badged: { position: "absolute", top: 0, left: 0 },
}))
