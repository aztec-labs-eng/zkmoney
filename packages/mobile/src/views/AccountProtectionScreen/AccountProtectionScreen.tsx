import { StyleSheet, View } from "react-native"
import {
  GradientSpinner,
  ProtectionCard,
  ScreenHeader,
  SettingsGroup,
  space,
  type SettingsRowProps,
} from "@obsidion/mobile-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import protectionCopy from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"
import type { EngineProtection } from "@obsidion/mobile-engine/protocol"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import { protectionView, type Rating } from "../../logic/protection/protection"
import { passkeyPlace } from "../../logic/secondKey/secondKey"
import { phoneKeyIcon } from "../SecondKeySheet/SecondKeySheet"
import { copy } from "./AccountProtectionScreen.copy"

/** The web's rating of an account's keys. */
export const RATING: Rating = { level: protectionLevel, sentence: protectionSentence }

/**
 * Account protection, from Settings: the account's level on the web's card, then its keys. A key
 * that doesn't work on this phone, another phone's phone key or this phone's once Face ID changed,
 * shows dimmed.
 */
export function AccountProtectionScreen({
  protection,
  method,
  onBack,
}: {
  /** The account's keys, once the page has read them. */
  protection?: EngineProtection
  /** How the phone checks its owner, which names the phone key. */
  method: UnlockMethod["kind"]
  onBack(): void
}) {
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {protection ? (
        <Keys protection={protection} method={method} />
      ) : (
        <View style={styles.waiting}>
          <GradientSpinner />
        </View>
      )}
    </>
  )
}

function Keys({
  protection,
  method,
}: {
  protection: EngineProtection
  method: UnlockMethod["kind"]
}) {
  const { level, sentence } = protectionView(protection, RATING, copy.card(method))
  const { passkey, backup, second } = protection
  const rows: SettingsRowProps[] = [
    {
      kind: "item",
      label: copy.passkey(!!backup, second),
      icon: "key",
      detail: passkeyPlace(passkey, copy.passkeyPlace),
    },
    ...(second
      ? [
          {
            kind: "item",
            label: copy.keyName(second, !!backup),
            icon: second === "passkey" || second === "unread" ? "key" : phoneKeyIcon(method),
            detail: copy.keyPlace(second, method),
            dimmed: second === "stopped" || second === "otherPhone",
          } as const,
        ]
      : []),
  ]
  return (
    <>
      <ProtectionCard level={level} title={protectionCopy.title} levelLabel={levels[level]}>
        {sentence}
      </ProtectionCard>
      <SettingsGroup title={copy.onAccount} rows={rows} />
    </>
  )
}

const styles = StyleSheet.create({
  waiting: { alignItems: "center", paddingVertical: space[32] },
})
