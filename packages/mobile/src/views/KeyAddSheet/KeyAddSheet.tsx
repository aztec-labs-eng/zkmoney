import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import { Alert, StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Card,
  DetailRows,
  Disc,
  GradientSpinner,
  GroupLabel,
  ListRow,
  NoteLine,
  Sheet,
  SheetHead,
  Text,
  TextButton,
  space,
  type DetailItem,
} from "@obsidion/mobile-ds"
import type {
  BackupPlace,
  EngineFailure,
  EngineKeyAdd,
  EngineReply,
  KeyAddAction,
  KeyAddMove,
  KeyAddSigned,
  SignUpPasskey,
} from "@obsidion/mobile-engine/protocol"
import type { EngineClient, UnlockMethod } from "../../logic/engineClient/engineClient"
import { fill } from "../../logic/fill/fill"
import {
  addedKey,
  attempting,
  charge,
  chargedLine,
  closeAction,
  holdLines,
  inlineLine,
  trackerRows,
  type AddedKey,
} from "../../logic/keyAdd/keyAdd"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { ProgressStep } from "../ProgressStep/ProgressStep"
import { ReportAction } from "../ReportAction/ReportAction"
import { Places } from "../SecondKeySheet/SecondKeySheet"
import { copy } from "./KeyAddSheet.copy"

type Screen<S extends EngineKeyAdd["screen"]> = Extract<EngineKeyAdd, { screen: S }>

interface Props {
  engine: EngineClient
  /** The key the person picked on Account protection, before a saved attempt names its own. */
  picked?: AddedKey
  method: UnlockMethod["kind"]
  /** The passkey that signed in, which names where a backup can't go. */
  passkey?: SignUpPasskey
  /** Where this phone can create a backup passkey. */
  places: readonly BackupPlace[]
  onClose(): void
}

/**
 * A later key's add (P1.7, P1.8): what it costs and takes, where a backup goes, then the tracker
 * until the key is on the account. Closing it before an attempt is saved ends the add; closing the
 * tracker leaves the add running. Once an attempt ends with no key, the sheet closes.
 */
export function KeyAddSheet({ engine, picked, method, passkey, places, onClose }: Props) {
  const store = engine.store("keyAdd")
  const add = useSyncExternalStore(store.subscribe, store.get)
  const key = addedKey(picked, add)
  const [placing, setPlacing] = useState(false)
  /** The key being made, and the last one asked for, which Try again makes again. */
  const [making, setMaking] = useState<"phoneKey" | BackupPlace>()
  const last = useRef<"phoneKey" | BackupPlace>(undefined)
  /** A request that failed where the add's screen shows no failure. */
  const [failure, setFailure] = useState<EngineFailure>()
  const settled = (reply: EngineReply<"keyAdd" | "keyAddCreate" | "keyAddSign">) =>
    setFailure(reply.ok || reply.failure.code === "aborted" ? undefined : reply.failure)
  const act = (action: KeyAddAction) => void engine.request("keyAdd", action).then(settled)
  const sign = (step: KeyAddSigned["step"]) =>
    void engine.requestSigned("keyAddSign", { step }).then(settled)
  const make = async (where?: BackupPlace) => {
    last.current = where ?? "phoneKey"
    setMaking(where ?? "phoneKey")
    setFailure(undefined)
    settled(
      where
        ? await engine.requestBackupPasskey("keyAddCreate", { key: "backupPasskey", where })
        : await engine.requestPhoneKey("keyAddCreate", { key: "phoneKey" }),
    )
    setMaking(undefined)
  }
  /** The sheet showed a saved attempt, which a screen that loads may sit over. */
  const attempted = useRef(false)
  if (attempting(add)) attempted.current = true
  const close = () => {
    const action = closeAction(add, attempted.current)
    if (action) act({ action })
    onClose()
  }
  /** Drops the saved attempt once the person confirms: nothing it did comes back. */
  const stop = () =>
    Alert.alert(copy.stop.title, copy.stop.lead(key, method), [
      { text: copy.stop.keep, style: "cancel" },
      { text: copy.stop.stop, style: "destructive", onPress: () => act({ action: "cancel" }) },
    ])
  // An attempt that ended with no key, or a cancel, leaves the account's keys: the sheet goes.
  const shown = useRef(false)
  const idle = add?.screen === "keys" && !add.checking && !add.busy
  useEffect(() => {
    if (!idle) shown.current = true
    else if (shown.current) onClose()
  }, [idle, onClose])
  const run = (move: KeyAddMove, failed: Screen<"failed">) => {
    const { step } = failed.failure
    switch (move) {
      case "retry":
        if (step === "approve" || step === "fund") return sign(step)
        if (step === "add" && last.current)
          return void make(last.current === "phoneKey" ? undefined : last.current)
        return act({ action: "dismiss" })
      case "back":
        return act({ action: "dismiss" })
      case "cancel":
        // A sheet whose only way on is dropping the attempt drops it at once, as the web's does.
        return failed.primary === "cancel" ? act({ action: "cancel" }) : stop()
      case "keys":
        if (failed.canCancel) act({ action: "cancel" })
        else act({ action: "dismiss" })
        return act({ action: "retryRead", read: "keys" })
      case "check":
        return act({ action: "check" })
      case "close":
        return close()
    }
  }
  const message = failure && <FailureMessage failure={failure} reports={engine.reports} />
  return (
    <Sheet onClose={making ? undefined : close}>
      {add?.screen === "intro" && placing && key === "backupPasskey" ? (
        <Places
          view={{
            kind: "choosing",
            adding: !!making,
            ...(making && making !== "phoneKey" && { where: making }),
            passkey,
            phoneKey: false,
            places,
          }}
          failure={message}
          onPick={(where) => void make(where)}
          onBack={() => setPlacing(false)}
        />
      ) : add?.screen === "intro" ? (
        <Intro
          add={add}
          added={key ?? "backupPasskey"}
          method={method}
          busy={!!making || add.busy}
          failure={message}
          onContinue={() =>
            key === "phoneKey"
              ? void make()
              : places.length === 1
              ? void make(places[0])
              : setPlacing(true)
          }
          onCancel={close}
        />
      ) : add?.screen === "held" ? (
        <Held
          add={add}
          onCheck={() => {
            act({ action: "retryRead", read: "entry" })
            act({ action: "start" })
          }}
          onClose={close}
        />
      ) : add?.screen === "tracker" ? (
        <Tracker
          add={add}
          added={key}
          method={method}
          failure={message}
          onAsk={sign}
          onCheck={() => act({ action: "check" })}
          onCancel={stop}
          onClose={close}
        />
      ) : add?.screen === "failed" ? (
        <Failed
          add={add}
          engine={engine}
          otherPlace={key === "backupPasskey" && places.length > 1}
          onMove={(move) => run(move, add)}
        />
      ) : add?.screen === "done" ? (
        <Ended
          title={copy.done.title}
          lead={copy.done.lead(key, method)}
          rows={add.paid ? [[copy.done.cost, charge(add.paid)]] : []}
          button={copy.done.done}
          onPress={close}
        />
      ) : add?.screen === "recovery" ? (
        <Ended
          {...copy.recovery[add.state]}
          button={add.state === "recovered" ? copy.done.done : copy.close}
          onPress={close}
        />
      ) : add?.screen === "unreadable" ? (
        <View style={styles.body}>
          <Announced tone="bad">{copy.unreadable}</Announced>
          <Button
            title={copy.tryAgain}
            onPress={() => act({ action: "retryRead", read: add.read })}
          />
        </View>
      ) : (
        <View style={styles.waiting}>
          <GradientSpinner />
        </View>
      )}
    </Sheet>
  )
}

/** P1.7: what the add costs and takes, and the three approvals it asks for. */
function Intro({
  add,
  added,
  method,
  busy,
  failure,
  onContinue,
  onCancel,
}: {
  add: Screen<"intro">
  added: AddedKey
  method: UnlockMethod["kind"]
  busy: boolean
  failure: ReactNode
  onContinue(): void
  onCancel(): void
}) {
  const minutes = String(Math.max(1, Math.round(add.seconds / 60)))
  const rows: DetailItem[] = [
    [copy.takes, fill(copy.takesValue, { minutes })],
    ...(add.fee ? [[copy.fee, charge(add.fee)] as const] : []),
    [copy.address, copy.changes],
    ...(add.links > 0
      ? [
          [
            copy.links,
            fill(add.links === 1 ? copy.linksValue.one : copy.linksValue.many, {
              count: String(add.links),
            }),
          ] as const,
        ]
      : []),
  ]
  const steps = copy.steps(added)
  return (
    <>
      <SheetHead
        mark={<Disc icon="shield-check" shape="tile" tone="brand" />}
        title={copy.title[added]}
        subtitle={copy.lead(added, method)}
      />
      <View style={styles.body}>
        <DetailRows rows={rows} />
        <NoteLine icon="info" label={copy.note} />
        <GroupLabel>{copy.approvals}</GroupLabel>
        <Card
          padding={space[16]}
          style={styles.steps}
          accessible
          accessibilityLabel={steps.join(". ")}
        >
          {steps.map((step) => (
            <Text key={step} variant="label">
              {step}
            </Text>
          ))}
        </Card>
        {failure}
        <Button title={copy.continue} busy={busy} onPress={onContinue} />
        <Button buttonStyle="secondary" title={copy.cancel} isDisabled={busy} onPress={onCancel} />
      </View>
    </>
  )
}

/** What holds the add from starting. */
function Held({
  add,
  onCheck,
  onClose,
}: {
  add: Screen<"held">
  onCheck(): void
  onClose(): void
}) {
  return (
    <>
      <SheetHead title={copy.held.title} subtitle={copy.held.lead} />
      <View style={styles.body}>
        {holdLines(add.holds, copy.held.holds).map(({ label, detail }) => (
          <ListRow key={label} title={label} subtitle={detail} />
        ))}
        <Button title={copy.held.check} onPress={onCheck} />
        <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
      </View>
    </>
  )
}

/** P1.8: the attempt's four rows, and the button for the step the person's tap runs next. */
function Tracker({
  add,
  added,
  method,
  failure,
  onAsk,
  onCheck,
  onCancel,
  onClose,
}: {
  add: Screen<"tracker">
  added: AddedKey | undefined
  method: UnlockMethod["kind"]
  failure: ReactNode
  onAsk(step: KeyAddSigned["step"]): void
  onCheck(): void
  onCancel(): void
  onClose(): void
}) {
  const words = copy.tracker
  const { savedIn } = add
  const savedLine =
    added === "phoneKey"
      ? words.phoneKeyPlace[method]
      : savedIn && "securityKey" in savedIn
      ? words.savedOnKey
      : savedIn && fill(words.savedIn, { manager: savedIn.manager })
  const rows = trackerRows(add, {
    saved: words.saved[added ?? "unknown"],
    ...(savedLine && { savedLine }),
    rows: words.rows,
    left: words.left,
    delayed: words.delayed,
    automatic: words.automatic,
  })
  const { ask } = add
  return (
    <>
      <SheetHead
        title={words.title[added ?? "unknown"]}
        subtitle={fill(words.progress, { step: String(add.step) })}
      />
      <View style={styles.body}>
        <View>
          {rows.map((row, i) => (
            <ProgressStep key={i} {...row} last={i === rows.length - 1} spoken />
          ))}
        </View>
        <NoteLine icon="info" label={words.note} />
        {add.failure ? (
          <Announced tone="bad">
            {inlineLine(add.failure, { ...words.inline, charged: copy.charged })}
          </Announced>
        ) : (
          failure
        )}
        {ask ? (
          <Button
            title={words.ask[ask]}
            busy={add.busy || add.checking}
            onPress={() => onAsk(ask)}
          />
        ) : (
          add.failure && (
            <Button title={copy.held.check} busy={add.busy || add.checking} onPress={onCheck} />
          )
        )}
        {add.canCancel && !add.busy && (
          <View style={styles.aside}>
            <TextButton label={copy.moves.cancel} onPress={onCancel} />
          </View>
        )}
        <Button buttonStyle="secondary" title={copy.close} onPress={onClose} />
      </View>
    </>
  )
}

/** A step that failed over the screen it stopped, worded and with buttons as the web's sheet. */
function Failed({
  add,
  engine,
  otherPlace,
  onMove,
}: {
  add: Screen<"failed">
  engine: EngineClient
  /** Going back reopens the places to pick another. */
  otherPlace: boolean
  onMove(move: KeyAddMove): void
}) {
  const { failure, sheet, primary, secondary, busy } = add
  const { title, lead } = copy.failed[sheet]
  const label = (move: Exclude<KeyAddMove, "report">) =>
    move === "back" && otherPlace
      ? copy.otherPlace
      : move === "cancel" && sheet === "damaged"
      ? copy.startOver
      : copy.moves[move]
  const button = (move: KeyAddMove | undefined, secondary?: true) =>
    move &&
    move !== "report" && (
      <Button
        buttonStyle={secondary && "secondary"}
        title={label(move)}
        busy={!secondary && busy}
        isDisabled={secondary && busy}
        onPress={() => onMove(move)}
      />
    )
  const charged = chargedLine(failure, copy.charged)
  return (
    <>
      <SheetHead title={title} />
      <View style={styles.body}>
        <Announced tone="secondary" align="center">
          {[lead, charged].filter(Boolean).join(" ")}
        </Announced>
        {failure.leftover && <NoteLine icon="info" label={copy.leftover} />}
        {button(primary)}
        {button(secondary, true)}
        {(!secondary || secondary === "report") && primary !== "close" && button("close", true)}
        {(primary === "report" || secondary === "report") && (
          <ReportAction
            failure={{ code: failure.code ?? "unknown", report: failure.report }}
            title={title}
            reports={engine.reports}
          />
        )}
      </View>
    </>
  )
}

/** The add's end: the key on the account, or its money held or back. */
function Ended({
  title,
  lead,
  rows = [],
  button,
  onPress,
}: {
  title: string
  lead: string
  rows?: DetailItem[]
  button: string
  onPress(): void
}) {
  return (
    <>
      <SheetHead title={title} subtitle={lead} />
      <View style={styles.body}>
        {rows.length > 0 && <DetailRows rows={rows} />}
        <Button title={button} onPress={onPress} />
      </View>
    </>
  )
}

const styles = StyleSheet.create({
  body: { gap: space[16] },
  steps: { gap: space[16] },
  aside: { alignSelf: "center" },
  waiting: { alignItems: "center", paddingVertical: space[32] },
})
