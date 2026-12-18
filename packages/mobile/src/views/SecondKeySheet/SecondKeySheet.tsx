import { useRef, useState, type ReactNode } from "react"
import { Platform, StyleSheet, View } from "react-native"
import {
  Button,
  Disc,
  GradientSpinner,
  Icon,
  ListRow,
  NoteLine,
  ProtectionCard,
  Sheet,
  SheetHead,
  Text,
  opacity,
  size,
  space,
  usePalette,
} from "@obsidion/mobile-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import protection from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"
import type { BackupPlace, SignUpPasskey } from "@obsidion/mobile-engine/protocol"
import type { UnlockMethod } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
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
  /** Creates a backup passkey where the person picked. */
  onBackupPasskey(where: BackupPlace): void
  /** Goes on with the passkey alone. */
  onSkip(): void
  onDone(): void
}

type Choosing = Extract<SecondKeyView, { kind: "choosing" }>
type Pick = "phoneKey" | BackupPlace

/**
 * The sheet that rises over the account being created once its passkey is saved: Add a second key,
 * with the account's protection and the keys to add beside the passkey, or Not now. A backup passkey
 * first asks where it goes. Swiping it away is Not now. Once the second key went on, it says the
 * account is ready, with both keys.
 */
export function SecondKeySheet(props: Props) {
  const { view, method, onDone } = props
  // The choice answers once: iOS may report the sheet's dismissal after the page took it down.
  const skipped = useRef(false)
  const skip = () => {
    if (skipped.current) return
    skipped.current = true
    props.onSkip()
  }
  // The sheet asks where a backup goes once the person picks one. The last pick shows its failure.
  const [placing, setPlacing] = useState(false)
  const [last, setLast] = useState<Pick>()
  if (view.kind === "added") {
    return (
      <Sheet onClose={onDone}>
        <Ready passkey={view.passkey} backup={view.backup} method={method} onDone={onDone} />
      </Sheet>
    )
  }
  const pick = (key: Pick) => {
    setLast(key)
    if (key === "phoneKey") props.onPhoneKey()
    else props.onBackupPasskey(key)
  }
  const { failure: failed } = view
  const failure = failed && last && (
    <FailureMessage
      failure={failed}
      reports={props.reports}
      // A refused backup says why, and the other places are the way on.
      words={
        failed.refusal
          ? undefined
          : failed.passkeyWritten
          ? `${copy.failed} ${copy.leftover}`
          : copy.failed
      }
      onRetry={failed.refusal ? undefined : () => pick(last)}
    />
  )
  const onPlaces = placing || !!view.where
  // The places take no swipe or back gesture, which would skip the second key: their Back returns.
  return (
    <Sheet onClose={view.adding || onPlaces ? undefined : skip}>
      {onPlaces ? (
        <Places
          view={view}
          failure={last !== "phoneKey" && failure}
          note={copy.place.note}
          onPick={pick}
          onBack={() => setPlacing(false)}
        />
      ) : (
        <Choice
          view={view}
          method={method}
          failure={last === "phoneKey" && failure}
          onPhoneKey={() => pick("phoneKey")}
          onBackup={() => setPlacing(true)}
          onSkip={skip}
        />
      )}
    </Sheet>
  )
}

/** Add a second key: the account's protection, the keys the phone offers, and Not now. */
function Choice({
  view,
  method,
  failure,
  onPhoneKey,
  onBackup,
  onSkip,
}: {
  view: Choosing
  method: UnlockMethod["kind"]
  failure: ReactNode
  onPhoneKey(): void
  onBackup(): void
  onSkip(): void
}) {
  const level = protectionLevel({ passkeys: 1, deviceBound: view.passkey?.deviceBound })
  const securityKey = view.passkey?.securityKey ?? false
  const sentence =
    level === "poor" && !securityKey
      ? copy.poorPhone
      : protectionSentence({ level, passkeys: 1, securityKey, manager: view.passkey?.manager })
  const option = copy.phoneKey[method]
  const backupLine = view.places.includes("securityKey")
    ? copy.backupPasskey.both
    : copy.backupPasskey.manager
  return (
    <>
      <SheetHead title={copy.title} subtitle={copy.subtitle} />
      <View style={styles.body}>
        <ProtectionCard level={level} title={protection.title} levelLabel={levels[level]}>
          {sentence}
        </ProtectionCard>
        {view.phoneKey && (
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
        )}
        {view.places.length > 0 && (
          <ListRow
            leading={<Disc icon="key" shape="tile" tone="control" size={size.optionMark} />}
            title={copy.backupPasskey.title}
            subtitle={backupLine}
            onPress={view.adding ? undefined : onBackup}
          />
        )}
        {failure}
        <Button
          buttonStyle="secondary"
          title={copy.notNow}
          isDisabled={view.adding}
          onPress={onSkip}
        />
      </View>
    </>
  )
}

/**
 * Create your backup passkey: the places the phone offers, and the sign-up passkey's manager,
 * dimmed, since a backup there adds no protection. A later add shows it too.
 */
export function Places({
  view,
  failure,
  note,
  onPick,
  onBack,
}: {
  view: Choosing
  failure: ReactNode
  /** Under the places: why a backup made now never moves. */
  note?: string
  onPick(where: BackupPlace): void
  onBack(): void
}) {
  const { passkey } = view
  const manager = passkey && !passkey.securityKey && !passkey.deviceBound && passkey.manager
  const { lead } = copy.place
  const subtitle = passkey?.securityKey
    ? lead.securityKey
    : passkey?.deviceBound
    ? lead.thisDevice
    : manager
    ? fill(lead.manager, { manager })
    : lead.unnamed
  const row = (where: BackupPlace, title: string, line?: string) =>
    view.places.includes(where) && (
      <ListRow
        leading={
          view.adding && view.where === where ? (
            <GradientSpinner size={size.optionMark} />
          ) : (
            <Disc icon={placeIcon(where)} shape="tile" tone="control" size={size.optionMark} />
          )
        }
        title={title}
        subtitle={line}
        onPress={view.adding ? undefined : () => onPick(where)}
      />
    )
  const keyLine = copy.place.securityKey.line[Platform.OS === "ios" ? "ios" : "android"]
  // No example that names the manager the passkey is already in.
  const { example } = copy.place.manager
  const managerLine =
    manager === example ? undefined : fill(copy.place.manager.line, { manager: example })
  return (
    <>
      <SheetHead
        title={copy.place.title}
        subtitle={subtitle}
        onBack={view.adding ? undefined : onBack}
      />
      <View style={styles.body}>
        {row("securityKey", copy.place.securityKey.title, keyLine)}
        {row("manager", copy.place.manager.title, managerLine)}
        {manager && (
          <View
            style={styles.held}
            accessible
            accessibilityLabel={`${manager}, ${copy.place.held}`}
            accessibilityState={{ disabled: true }}
          >
            <ListRow
              leading={<Disc icon="key" shape="tile" tone="control" size={size.optionMark} />}
              title={manager}
              subtitle={copy.place.held}
            />
          </View>
        )}
        {failure}
        {note && <NoteLine icon="info" label={note} />}
      </View>
    </>
  )
}

/** The account's two keys, once the second key went on beside the passkey. */
function Ready({
  passkey,
  backup,
  method,
  onDone,
}: {
  passkey: SignUpPasskey | undefined
  /** The backup passkey, when it is the second key. */
  backup: SignUpPasskey | undefined
  method: UnlockMethod["kind"]
  onDone(): void
}) {
  const sentence = backup
    ? protectionSentence({ level: "excellent", passkeys: 2, securityKey: backup.securityKey })
    : readySentence(passkey, copy.ready.sentence)
  return (
    <>
      <SheetHead title={copy.ready.title} subtitle={backup && copy.ready.lead} />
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
          {backup ? (
            <KeyRow
              icon={placeIcon(backup.securityKey ? "securityKey" : "manager")}
              name={copy.ready.backup}
              place={passkeyPlace(backup, copy.passkeyPlace)}
            />
          ) : (
            <KeyRow
              icon={phoneKeyIcon(method)}
              name={copy.ready.phoneKey}
              place={copy.ready.phoneKeyPlace[method]}
            />
          )}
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
  icon: "key" | "scan" | "fingerprint" | "shield-check"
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

/** A security key's mark, the design set having no key's own, or a password manager's. */
const placeIcon = (where: BackupPlace) => (where === "securityKey" ? "shield-check" : "key")

const styles = StyleSheet.create({
  body: { gap: space[16] },
  keys: { gap: space[8] },
  key: { flex: 1, gap: space[4] },
  held: { opacity: opacity.off },
})
