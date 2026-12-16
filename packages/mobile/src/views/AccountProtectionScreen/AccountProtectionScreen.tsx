import { useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Disc,
  GradientSpinner,
  GroupLabel,
  ListRow,
  NoteLine,
  ProtectionCard,
  ScreenHeader,
  SettingsGroup,
  size,
  space,
  type SettingsRowProps,
} from "@obsidion/mobile-ds"
import levels from "@obsidion/wallet-features/identity/protectionLevels.copy"
import { protectionLevel } from "@obsidion/wallet-features/identity/protectionLevel"
import { protectionSentence } from "@obsidion/wallet-features/identity/protectionSentence"
import protectionCopy from "@obsidion/wallet-features/backupPasskey/AccountProtection/AccountProtection.copy"
import type { BackupPlace, EngineKeyAdd, EngineProtection } from "@obsidion/mobile-engine/protocol"
import type { EngineClient, UnlockMethod } from "../../logic/engineClient/engineClient"
import { addedKey, attempting, type AddedKey } from "../../logic/keyAdd/keyAdd"
import { fill } from "../../logic/fill/fill"
import { protectionView, type Rating } from "../../logic/protection/protection"
import { passkeyPlace } from "../../logic/secondKey/secondKey"
import { copy as addCopy } from "../KeyAddSheet/KeyAddSheet.copy"
import { phoneKeyIcon } from "../SecondKeySheet/SecondKeySheet"
import { copy as secondKey } from "../SecondKeySheet/SecondKeySheet.copy"
import { copy } from "./AccountProtectionScreen.copy"

/** The web's rating of an account's keys. */
export const RATING: Rating = { level: protectionLevel, sentence: protectionSentence }

/**
 * Account protection, from Settings: the account's level on the web's card, then its keys. On an
 * account with two, a badge marks the passkey that logged in on this phone, and another this phone's
 * phone key, which approves payments here. A key that doesn't work on this phone, another phone's
 * phone key or this phone's once Face ID changed, shows dimmed. An account with one key offers a
 * second (P4.4), and an add under way shows its step.
 */
export function AccountProtectionScreen({
  engine,
  protection,
  method,
  places,
  onAdd,
  onBack,
}: {
  engine: EngineClient
  /** The account's keys, once the page has read them. */
  protection?: EngineProtection
  /** How the phone checks its owner, which names the phone key. */
  method: UnlockMethod["kind"]
  /** Where this phone can create a backup passkey. */
  places: readonly BackupPlace[]
  /** Opens the add's sheet, for the key the person picked or the add under way. */
  onAdd(key?: AddedKey): void
  onBack(): void
}) {
  const store = engine.store("keyAdd")
  const add = useSyncExternalStore(store.subscribe, store.get)
  const pick = (key: AddedKey) => {
    void engine.request("keyAdd", { action: "start" })
    onAdd(key)
  }
  return (
    <>
      <ScreenHeader title={copy.title} backLabel={copy.back} onBack={onBack} />
      {protection ? (
        <>
          <Keys protection={protection} method={method} />
          {attempting(add) ? (
            <Adding add={add} onOpen={() => onAdd()} />
          ) : (
            !protection.second &&
            add?.screen === "keys" && (
              <Offer
                phoneKey={add.phoneKey && engine.phoneKeyAvailable()}
                backup={places.length > 0}
                method={method}
                onPick={pick}
              />
            )
          )}
        </>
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
  const signedIn: SettingsRowProps = {
    kind: "item",
    label: copy.passkey(!!backup, second),
    icon: "key",
    detail: passkeyPlace(passkey, copy.passkeyPlace),
    ...(second && { badge: { label: copy.loggedIn, tone: "paid", icon: "check" } }),
  }
  const other: SettingsRowProps | undefined = second && {
    kind: "item",
    label: copy.keyName(second, !!backup),
    icon: second === "passkey" || second === "unread" ? "key" : phoneKeyIcon(method),
    detail: copy.keyPlace(second, method),
    dimmed: second === "stopped" || second === "otherPhone",
    ...(second === "phoneKey" && { badge: { label: copy.approvesPayments, tone: "cancelled" } }),
  }
  // One order, whichever passkey logged in: the first passkey, the backup, then the phone key.
  const rows = !other ? [signedIn] : backup ? [other, signedIn] : [signedIn, other]
  return (
    <>
      <ProtectionCard level={level} title={protectionCopy.title} levelLabel={levels[level]}>
        {sentence}
      </ProtectionCard>
      <SettingsGroup title={copy.onAccount} rows={rows} />
    </>
  )
}

/** P4.4: the keys this phone can add beside the passkey, priced as a later add. */
function Offer({
  phoneKey,
  backup,
  method,
  onPick,
}: {
  phoneKey: boolean
  backup: boolean
  method: UnlockMethod["kind"]
  onPick(key: AddedKey): void
}) {
  if (!phoneKey && !backup) return null
  return (
    <View style={styles.group}>
      <GroupLabel>{copy.add.title}</GroupLabel>
      {phoneKey && (
        <ListRow
          leading={<Disc icon={phoneKeyIcon(method)} shape="tile" size={size.optionMark} />}
          title={secondKey.phoneKey[method].title}
          subtitle={copy.add.phoneKey(method)}
          onPress={() => onPick("phoneKey")}
        />
      )}
      {backup && (
        <ListRow
          leading={<Disc icon="key" shape="tile" tone="control" size={size.optionMark} />}
          title={secondKey.backupPasskey.title}
          subtitle={copy.add.backupPasskey}
          onPress={() => onPick("backupPasskey")}
        />
      )}
      <NoteLine icon="info" label={copy.add.note} />
    </View>
  )
}

/** The add under way: its step, or that it waits on the person, which opens its sheet. */
function Adding({ add, onOpen }: { add: EngineKeyAdd | undefined; onOpen(): void }) {
  const running = add?.screen === "tracker" && !add.failure && (!add.ask || add.busy)
  const subtitle =
    add?.screen === "tracker"
      ? running
        ? fill(addCopy.tracker.progress, { step: String(add.step) })
        : add.failure
        ? addCopy.row.failed
        : addCopy.row.waiting
      : add?.screen === "recovery"
      ? addCopy.recovery[add.state].title
      : add?.screen === "done"
      ? addCopy.row.done
      : addCopy.row.failed
  return (
    <ListRow
      leading={
        running ? (
          <GradientSpinner size={size.optionMark} />
        ) : (
          <Disc icon="key" shape="tile" tone="control" size={size.optionMark} />
        )
      }
      title={addCopy.tracker.title[addedKey(undefined, add) ?? "unknown"]}
      subtitle={subtitle}
      onPress={onOpen}
    />
  )
}

const styles = StyleSheet.create({
  waiting: { alignItems: "center", paddingVertical: space[32] },
  group: { gap: space[8] },
})
