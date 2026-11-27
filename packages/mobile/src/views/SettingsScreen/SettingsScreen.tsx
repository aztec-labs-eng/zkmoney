import { Linking, StyleSheet, View } from "react-native"
import {
  Avatar,
  backgrounds,
  ScreenHeader,
  SettingsGroup,
  size,
  space,
  Text,
} from "@obsidion/mobile-ds"
import type { ReactNode } from "react"
import type { AppearanceChoice, ThemeChoice } from "../../logic/appearance/appearance"
import { PRIVACY_URL, TERMS_URL } from "../../logic/legal/legal"
import { copy } from "./SettingsScreen.copy"

/** The web wallet's links, as its Settings names them. */
const FAQ_URL = "https://docs.zk.money/docs/faq"
const X_URL = "https://x.com/zk_money"

const THEMES: readonly ThemeChoice[] = ["system", "light", "dark"]

/**
 * Settings: the account's @tag, then the look, Hide balance, whether each launch asks for the
 * passkey, and what the app and the network are, with the web's links, the Terms and the Privacy
 * Policy.
 */
export function SettingsScreen({
  tag,
  look,
  onLook,
  hidden,
  onHide,
  askPasskey,
  onAskPasskey,
  network,
  app,
  pageBuild,
  onBack,
}: {
  /** The account's @tag, when it has one. */
  tag?: string
  /** The theme and background Settings picked. */
  look: AppearanceChoice
  onLook(change: Partial<AppearanceChoice>): void
  /** The balances are hidden, as Wallet's eye hides them. */
  hidden: boolean
  onHide(hide: boolean): void
  /** Each launch asks for the passkey: the phone keeps no key that opens the account without it. */
  askPasskey: boolean
  onAskPasskey(ask: boolean): void
  /** The network the wallet page runs on, once it has said. */
  network?: string
  /** The app's version and build number. */
  app: { version: string; build: string }
  /** When the wallet page was built, once it has said. */
  pageBuild?: string
  onBack(): void
}) {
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
        <SettingsGroup
          title={copy.background}
          rows={backgrounds.map((background) => ({
            kind: "choice",
            label: copy.backgrounds[background],
            checked: look.background === background,
            onPress: () => onLook({ background }),
          }))}
        />
      </Section>
      <Section label={copy.privacy}>
        <SettingsGroup
          rows={[{ kind: "switch", label: copy.hideBalance, on: hidden, onChange: onHide }]}
        />
      </Section>
      <Section label={copy.security}>
        <SettingsGroup
          rows={[
            { kind: "switch", label: copy.askPasskey, on: askPasskey, onChange: onAskPasskey },
          ]}
        />
        <Text variant="caption" tone="secondary">
          {copy.askPasskeyNote}
        </Text>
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
