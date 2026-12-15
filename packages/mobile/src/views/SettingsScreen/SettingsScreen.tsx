import { Linking, Platform, StyleSheet, View } from "react-native"
import { Avatar, ScreenHeader, SettingsGroup, size, space, Text } from "@obsidion/mobile-ds"
import { useState, useSyncExternalStore, type ReactNode } from "react"
import type { AppearanceChoice, ThemeChoice } from "../../logic/appearance/appearance"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import type { ShowingWork } from "../../logic/payment/showingWork"
import { copy } from "./SettingsScreen.copy"

/** The web wallet's links, as its Settings names them. */
const FAQ_URL = "https://docs.zk.money/docs/faq"
const X_URL = "https://x.com/zk_money"

const THEMES: readonly ThemeChoice[] = ["system", "light", "dark"]

/** TEST ONLY: how often, in minutes, the background check for payments may run. */
const CHECK_EVERY = [20, 60, 180] as const

/** TEST ONLY: the native module's background check interval. */
export interface CheckPace {
  checkEvery(): number
  setCheckEvery(minutes: number): void
}

/**
 * TEST ONLY: whether a server's silent pushes wake the app to check for payments
 * (TransferCheck.swift).
 */
export interface BackgroundChecks {
  get(): boolean
  set(on: boolean): void
}

/**
 * Settings: the account's @tag, then the look, whether the phone shows a payment while the person is
 * away, whether a server wakes the app to check for payments (a test build's) and how often the
 * phone checks for payments then, Hide balance, the usage data the phone shares and whether Face ID
 * or a fingerprint opens the wallet, and what the app and the network are, with the web's links,
 * the Terms and the Privacy Policy.
 */
export function SettingsScreen({
  tag,
  look,
  onLook,
  hidden,
  onHide,
  sharing,
  onShare,
  unlock,
  unlockOn,
  onUnlock,
  showingWork,
  backgroundChecks,
  checkPace,
  network,
  app,
  pageBuild,
  onBack,
}: {
  /** The account's @tag, when it has one. */
  tag?: string
  /** The theme Settings picked. */
  look: AppearanceChoice
  onLook(choice: AppearanceChoice): void
  /** The balances are hidden, as Wallet's eye hides them. */
  hidden: boolean
  onHide(hide: boolean): void
  /** The phone shares usage data: the web wallet's analytics consent, off until the person turns it on. */
  sharing: boolean
  onShare(share: boolean): void
  /** How the phone checks its owner. Absent on a phone with no such sensor: no switch shows. */
  unlock?: UnlockMethod
  /** Face ID or a fingerprint opens the wallet at launch, as the person set it. */
  unlockOn: boolean
  onUnlock(on: boolean): void
  /** Whether the phone shows a payment while the person is away, which only its settings change. */
  showingWork?: ShowingWork
  /** TEST ONLY: whether a server's silent pushes wake the app. Absent, no switch shows. */
  backgroundChecks?: BackgroundChecks
  /** TEST ONLY: how often the phone checks for payments while the app is away. Absent: no choice shows. */
  checkPace?: CheckPace
  /** The network the wallet page runs on, once it has said. */
  network?: string
  /** The app's version and build number. */
  app: { version: string; build: string }
  /** When the wallet page was built, once it has said. */
  pageBuild?: string
  onBack(): void
}) {
  const platform = Platform.OS === "ios" ? "ios" : "android"
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {tag && (
        <View style={styles.head} accessible accessibilityLabel={`@${tag}`}>
          <Avatar name={tag} size={size.profileAvatar} />
          <Text variant="title" align="center">
            @{tag}
          </Text>
        </View>
      )}
      <Section label={copy.appearance}>
        <SettingsGroup
          title={copy.theme}
          rows={THEMES.map((theme) => ({
            kind: "choice",
            label: copy.themes[theme],
            checked: look.theme === theme,
            onPress: () => onLook({ theme }),
          }))}
        />
      </Section>
      {(showingWork || backgroundChecks || checkPace) && (
        <Section label={copy.notifications}>
          {showingWork && <ShowingWorkSwitch showingWork={showingWork} platform={platform} />}
          {backgroundChecks && <BackgroundChecksSwitch checks={backgroundChecks} />}
          {checkPace && <CheckEveryGroup pace={checkPace} />}
        </Section>
      )}
      <Section label={copy.privacy}>
        <SettingsGroup
          rows={[
            { kind: "switch", label: copy.hideBalance, on: hidden, onChange: onHide },
            { kind: "switch", label: copy.usageData, on: sharing, onChange: onShare },
            ...(unlock
              ? [
                  {
                    kind: "switch",
                    label: copy.unlock[unlock.kind],
                    on: unlock.ready && unlockOn,
                    onChange: onUnlock,
                    disabled: !unlock.ready,
                  } as const,
                ]
              : []),
          ]}
        />
        {unlock && (
          <Text variant="caption" tone="secondary">
            {unlock.ready ? copy.unlockNote : copy.unlockSetUp[unlock.kind]}
          </Text>
        )}
      </Section>
      <Section label={copy.about}>
        <SettingsGroup
          rows={[
            ...(network ? [{ kind: "value", label: copy.network, value: network } as const] : []),
            { kind: "value", label: copy.version, value: copy.versionValue(app, pageBuild) },
            { kind: "link", label: copy.faqs, onPress: () => void Linking.openURL(FAQ_URL) },
            { kind: "link", label: copy.followOnX, onPress: () => void Linking.openURL(X_URL) },
            { kind: "link", label: copy.terms, onPress: () => void Linking.openURL(TERMS_URL) },
            {
              kind: "link",
              label: copy.privacyPolicy,
              onPress: () => void Linking.openURL(PRIVACY_URL),
            },
          ]}
        />
      </Section>
    </>
  )
}

/** Whether the phone shows a payment while the person is away, on a phone that can say. */
function ShowingWorkSwitch({
  showingWork,
  platform,
}: {
  showingWork: ShowingWork
  platform: "ios" | "android"
}) {
  const shown = useSyncExternalStore(showingWork.subscribe, showingWork.get)
  return (
    <>
      <SettingsGroup
        rows={[
          {
            kind: "switch",
            label: copy.showingWork[platform],
            on: shown,
            onChange: () => showingWork.change(),
          },
        ]}
      />
      <Text variant="caption" tone="secondary">
        {copy.showingWorkNote[platform]}
      </Text>
    </>
  )
}

/** TEST ONLY: the switch that registers the iPhone for a server's silent pushes. */
function BackgroundChecksSwitch({ checks }: { checks: BackgroundChecks }) {
  const [on, setOn] = useState(checks.get)
  return (
    <>
      <SettingsGroup
        rows={[
          {
            kind: "switch",
            label: copy.backgroundChecks,
            on,
            onChange: (next: boolean) => {
              checks.set(next)
              setOn(next)
            },
          },
        ]}
      />
      <Text variant="caption" tone="secondary">
        {copy.backgroundChecksNote}
      </Text>
    </>
  )
}

/** TEST ONLY: how often the phone checks for payments while the app is away. */
function CheckEveryGroup({ pace }: { pace: CheckPace }) {
  const [every, setEvery] = useState(() => pace.checkEvery())
  return (
    <>
      <SettingsGroup
        title={copy.checkEvery}
        rows={CHECK_EVERY.map((minutes) => ({
          kind: "choice",
          label: copy.checkEveryChoices[minutes],
          checked: every === minutes,
          onPress: () => {
            pace.setCheckEvery(minutes)
            setEvery(minutes)
          },
        }))}
      />
      <Text variant="caption" tone="secondary">
        {copy.checkEveryNote}
      </Text>
    </>
  )
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <Text variant="section" accessibilityRole="header">
        {label}
      </Text>
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  head: { alignItems: "center", gap: space[12] },
  section: { gap: space[12] },
})
