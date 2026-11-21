import type { EngineFailure, EngineState } from "@obsidion/mobile-engine/protocol"
import { useEffect, useState } from "react"
import { Linking, StyleSheet, View } from "react-native"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import {
  Announced,
  BrandTile,
  Button,
  Disc,
  IdentityChip,
  LinkRow,
  ListRow,
  Notice,
  Sheet,
  SheetHead,
  size,
  space,
  StatusPill,
  Text,
  TextButton,
  themedStyles,
} from "@obsidion/mobile-ds"
import type { RememberedAccount } from "../../logic/engineClient/engineClient"
import { debugText, failureWords } from "../../logic/failure/failure"
import type { SignInRoute } from "../../logic/passkey/passkey"
import type { SignIn } from "../../logic/signIn/signIn"
import { tilePage, type Action, type TilePage } from "../../logic/tilePage/tilePage"
import { elapsed } from "../../logic/time/time"
import { wayIn, type WayIn } from "../../logic/wayIn/wayIn"
import { Debug } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy } from "./TileScreen.copy"

const TERMS_URL = "https://docs.zk.money/terms"
const PRIVACY_URL = "https://docs.zk.money/privacy-policy"

/** The launch screen's tile, in points: the page puts it where the launch screen did. */
const TILE = 120
/** From the screen's middle to the words under the tile and its track. */
const WORDS_TOP = TILE / 2 + 28 + space[24]

interface Props {
  state: EngineState | undefined
  signIn: SignIn
  remembered?: RememberedAccount
  /** Absent when this build cannot sign in. */
  route?: SignInRoute["kind"]
  /** Why the app can't run the wallet, for a development build: no page, or another protocol. */
  problem?: string
  /** The last sign-out could not delete the account's data. */
  dataStayed?: EngineFailure
  /** Where "Create an account" goes; absent on a build with nowhere to send it. */
  signUp?: string
  /** With `credentialId`, the remembered account's passkey alone; without, any passkey. */
  onSignIn(credentialId?: string): void
  onForget(): void
}

/**
 * P1, "Tile in place": the launch screen's tile stays where it was, and the way in happens around
 * it, from the boot to the first balance. The page reads the clock each second, for the wait's
 * elapsed time and for when a step has run long.
 */
export function TileScreen({
  state,
  signIn,
  remembered,
  route,
  problem,
  dataStayed,
  signUp,
  onSignIn,
  onForget,
}: Props) {
  const styles = useStyles()
  const insets = useSafeAreaInsets()
  const now = useClock()
  const [notYou, setNotYou] = useState(false)
  const way = wayIn(state, signIn, now)
  const tag = remembered?.tag
  const page = tilePage(way, { tag, signUp: !!signUp, problem: !!problem })
  const asks = (action: Action) => action !== "create" && action !== "notYou"
  const press = (action: Action) => {
    if (action === "notYou") setNotYou(true)
    else if (action === "create") void (signUp && Linking.openURL(signUp))
    else onSignIn(action === "logInAs" ? remembered?.credentialId : undefined)
  }
  const label = (action: Action) => {
    switch (action) {
      case "logIn":
        return copy.logIn
      case "logInAs":
        return copy.logInAs(tag ?? "")
      case "another":
        return copy.anotherPasskey
      case "tryAgain":
        return copy.tryAgain
      case "otherDevice":
        return copy.otherDevice
      case "create":
        return copy.create
      case "notYou":
        return copy.notYou(tag ?? "")
    }
  }
  const note = route === "recorded" ? copy.testPasskey : route ? undefined : copy.unavailable
  // A build that can't ask for a passkey keeps its main button, off, and drops the small ones.
  const links = page.links.filter((action) => route || !asks(action))
  const actions = page.syncingMs !== undefined || page.primary || links.length > 0
  return (
    <View style={styles.screen}>
      <View
        style={styles.center}
        pointerEvents="none"
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <BrandTile size={TILE} track={page.track} />
      </View>
      <View
        style={[
          styles.below,
          { bottom: insets.bottom + (page.firstRun ? space[24] + space[40] : space[24]) },
        ]}
      >
        <View style={styles.words}>
          {page.tag && <IdentityChip compact name={`@${page.tag}`} />}
          {page.words === "landing" ? (
            <View style={styles.hero}>
              <Text variant="landing" align="center" accessibilityRole="header">
                {copy.title}
              </Text>
              <Text variant="lead" tone="secondary" align="center">
                {copy.lead}
              </Text>
            </View>
          ) : (
            <Words page={page} way={way} problem={problem} />
          )}
        </View>
        {actions && (
          <View style={styles.actions}>
            {page.syncingMs !== undefined && (
              <Notice
                icon="hourglass"
                title={copy.syncing}
                aside={elapsed(page.syncingMs)}
                body={copy.longWait}
              />
            )}
            {page.primary === "waiting" ? (
              <Button title={copy.waiting} buttonStyle="secondary" busy onPress={() => {}} />
            ) : (
              page.primary && (
                <Button
                  title={label(page.primary)}
                  isDisabled={!route && asks(page.primary)}
                  onPress={() => page.primary && page.primary !== "waiting" && press(page.primary)}
                />
              )
            )}
            {page.secondary && (
              <Button
                title={label(page.secondary)}
                buttonStyle="secondary"
                isDisabled={!route && asks(page.secondary)}
                onPress={() => page.secondary && press(page.secondary)}
              />
            )}
            {links.length > 0 && (
              <View style={styles.links}>
                {links.map((action) => (
                  <TextButton key={action} label={label(action)} onPress={() => press(action)} />
                ))}
              </View>
            )}
            {dataStayed && !page.syncingMs && (
              <View style={styles.message}>
                <Announced tone="warn" align="center">
                  {copy.dataStayed}
                </Announced>
                <Debug text={debugText(dataStayed)} />
              </View>
            )}
            {note && page.primary && (
              <Text variant="fine" tone="secondary" align="center">
                {note}
              </Text>
            )}
          </View>
        )}
      </View>
      {page.pill && (
        <View style={[styles.pill, { top: insets.top + space[16] }]}>
          {page.pill === "closed" ? (
            <StatusPill label={copy.closed} icon="info" />
          ) : (
            <StatusPill
              label={page.pill === "offline" ? copy.offline : copy.retrying}
              icon="alert"
              tone="warn"
            />
          )}
        </View>
      )}
      {page.firstRun && (
        <View style={[styles.legal, { bottom: insets.bottom + space[24] }]}>
          <LinkRow
            links={[
              { label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
              { label: copy.privacy, onPress: () => void Linking.openURL(PRIVACY_URL) },
            ]}
          />
        </View>
      )}
      <Sheet.Presence>
        {notYou && tag && (
          <Sheet onClose={() => setNotYou(false)}>
            <SheetHead
              title={copy.notYou(tag)}
              subtitle={copy.notYouLine}
              onClose={() => setNotYou(false)}
            />
            <View style={styles.options}>
              {signUp && (
                <ListRow
                  leading={<Disc icon="person" size={size.optionMark} shape="tile" />}
                  title={copy.create}
                  subtitle={copy.createLine}
                  onPress={() => {
                    setNotYou(false)
                    void Linking.openURL(signUp)
                  }}
                />
              )}
              <ListRow
                leading={
                  <Disc icon="user-unfollow" size={size.optionMark} shape="tile" tone="control" />
                }
                title={copy.forget(tag)}
                subtitle={copy.forgetLine}
                onPress={() => {
                  setNotYou(false)
                  onForget()
                }}
              />
            </View>
          </Sheet>
        )}
      </Sheet.Presence>
    </View>
  )
}

/** The title and the line under the chip: the one thing that changes from state to state. */
function Words({ page, way, problem }: { page: TilePage; way: WayIn; problem?: string }) {
  const styles = useStyles()
  if (page.words === "landing") return null
  const failure = way.error?.failure
  const words: { title?: string; line?: string } = copy.words[page.words]
  const line =
    page.words === "noWallet"
      ? (failure?.refusal?.message ?? words.line)
      : page.words === "failed" && failure
        ? failureWords(failure, failureCopy)
        : words.line
  const debug =
    page.words === "problem"
      ? problem
      : page.words === "retrying" && way.bootFailure
        ? debugText(way.bootFailure)
        : page.words === "failed" && failure
          ? debugText(failure)
          : undefined
  return (
    <View style={styles.lines}>
      {words.title && (
        <Announced variant="heading" align="center" style={styles.heading}>
          {words.title}
        </Announced>
      )}
      {line && (
        <Text tone="secondary" align="center" style={styles.readable}>
          {line}
        </Text>
      )}
      {debug && <Debug text={debug} />}
    </View>
  )
}

/** Now, in ms since the epoch, read again each second. */
function useClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])
  return now
}

const useStyles = themedStyles(({ color }) => ({
  screen: { flex: 1, backgroundColor: color.canvas, overflow: "hidden" },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  below: {
    position: "absolute",
    top: "50%",
    marginTop: WORDS_TOP,
    left: space[16],
    right: space[16],
    justifyContent: "space-between",
    gap: space[24],
  },
  words: { gap: space[16], alignItems: "center", paddingHorizontal: space[8] },
  hero: { gap: space[12], alignItems: "center" },
  lines: { alignSelf: "stretch", gap: space[6], alignItems: "center" },
  heading: { alignSelf: "stretch" },
  readable: { maxWidth: size.readable },
  actions: { gap: space[12] },
  links: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: space[12],
    paddingVertical: space[4],
  },
  message: { alignItems: "center", gap: space[4] },
  pill: { position: "absolute", left: space[16], right: space[16], alignItems: "center" },
  legal: { position: "absolute", left: 0, right: 0 },
  options: { gap: space[8] },
}))
