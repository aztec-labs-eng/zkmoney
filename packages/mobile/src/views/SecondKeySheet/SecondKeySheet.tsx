import { useRef } from "react"
import { StyleSheet, View } from "react-native"
import {
  Button,
  Disc,
  GradientSpinner,
  Icon,
  ListRow,
  ProtectionCard,
  Sheet,
  SheetHead,
  Text,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import protection from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"
import type { SignUpPasskey } from "@obsidion/mobile-engine/protocol"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import type { Reports } from "../../logic/report/report"
import { passkeyPlace, readySentence, type SecondKeyView } from "../../logic/secondKey/secondKey"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy } from "./SecondKeySheet.copy"

interface Props {
  view: SecondKeyView
  /** How the phone checks its owner, which names the phone key. */
  method: UnlockMethod["kind"]
  reports: Reports
  /** Makes the phone key. */
  onPhoneKey(): void
  /** Goes on with the passkey alone. */
  onSkip(): void
  onDone(): void
}

/**
 * The sheet that rises over the account being created once its passkey is saved: Add a second key,
 * with the account's protection and the phone key to add beside the passkey, or Not now. Swiping it
 * away is Not now. Once the phone key went on, it says the account is ready, with both keys.
 */
export function SecondKeySheet({ view, method, reports, onPhoneKey, onSkip, onDone }: Props) {
  // The choice answers once: iOS may report the sheet's dismissal after the page took it down.
  const skipped = useRef(false)
  const skip = () => {
    if (skipped.current) return
    skipped.current = true
    onSkip()
  }
  if (view.kind === "added") {
    return (
      <Sheet onClose={onDone}>
        <Ready passkey={view.passkey} method={method} onDone={onDone} />
      </Sheet>
    )
  }
  const level = protectionLevel({ passkeys: 1, deviceBound: view.passkey?.deviceBound })
  const securityKey = view.passkey?.securityKey ?? false
  const sentence =
    level === "poor" && !securityKey
      ? copy.poorPhone
      : protectionSentence({ level, passkeys: 1, securityKey, manager: view.passkey?.manager })
  const option = copy.phoneKey[method]
  return (
    <Sheet onClose={view.adding ? undefined : skip}>
      <SheetHead title={copy.title} subtitle={copy.subtitle} />
      <View style={styles.body}>
        <ProtectionCard level={level} title={protection.title} levelLabel={levels[level]}>
          {sentence}
        </ProtectionCard>
        <ListRow
          leading={
            view.adding ? (
              <GradientSpinner size={size.optionMark} />
            ) : (
              <Disc icon={phoneKeyIcon(method)} shape="tile" size={size.optionMark} />
            )
          }
          title={option.title}
          subtitle={option.line}
          onPress={view.adding ? undefined : onPhoneKey}
        />
        {view.failure && (
          <FailureMessage
            failure={view.failure}
            reports={reports}
            words={copy.failed}
            onRetry={onPhoneKey}
          />
        )}
        <Button
          buttonStyle="secondary"
          title={copy.notNow}
          isDisabled={view.adding}
          onPress={skip}
        />
      </View>
    </Sheet>
  )
}

/** The account's two keys, once the phone key went on beside the passkey. */
function Ready({
  passkey,
  method,
  onDone,
}: {
  passkey: SignUpPasskey | undefined
  method: UnlockMethod["kind"]
  onDone(): void
}) {
  const sentence = readySentence(passkey, copy.ready.sentence)
  return (
    <>
      <SheetHead title={copy.ready.title} />
      <View style={styles.body}>
        <ProtectionCard level="excellent" title={protection.title} levelLabel={levels.excellent}>
          {sentence}
        </ProtectionCard>
        <View style={styles.keys}>
          <KeyRow
            icon="key"
            name={copy.ready.passkey}
            place={passkeyPlace(passkey, copy.passkeyPlace)}
          />
          <KeyRow
            icon={phoneKeyIcon(method)}
            name={copy.ready.phoneKey}
            place={copy.ready.phoneKeyPlace[method]}
          />
        </View>
        <Button title={copy.ready.done} onPress={onDone} />
      </View>
    </>
  )
}

/** One of the account's keys, checked: it is on the account. */
function KeyRow({
  icon,
  name,
  place,
}: {
  icon: "key" | "scan" | "fingerprint"
  name: string
  place: string
}) {
  const { color } = usePalette()
  return (
    <ListRow
      leading={<Disc icon={icon} shape="tile" tone="control" size={size.optionMark} />}
      accessibilityLabel={`${name}, ${place}`}
    >
      <View style={styles.key}>
        <Text variant="label">{name}</Text>
        <Text variant="caption" tone="secondary">
          {place}
        </Text>
      </View>
      <Icon name="check" size={size.rowActionIcon} color={color.good} />
    </ListRow>
  )
}

/** Face ID's mark on an iPhone that has it, a fingerprint's otherwise. */
export const phoneKeyIcon = (method: UnlockMethod["kind"]) =>
  method === "faceID" ? "scan" : "fingerprint"

const styles = StyleSheet.create({
  body: { gap: space[16] },
  keys: { gap: space[8] },
  key: { flex: 1, gap: space[4] },
})
