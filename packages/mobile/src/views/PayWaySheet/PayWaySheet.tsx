import type { EngineFailure, EnginePayWayDraft } from "@obsidion/mobile-engine/protocol"
import { useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Button,
  Chip,
  ChipRow,
  Disc,
  Field,
  ListRow,
  NoteLine,
  Sheet,
  SheetHead,
  Text,
  TextButton,
  size,
  space,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import landingCopy from "@obsidion/wallet-features/splits/SplitLandingScreen/SplitLandingScreen.copy"
import { useEngineReply } from "../../hooks/useEngineReply"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureWords } from "../../logic/failure/failure"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"

type Step = "choose" | "form" | "country" | "app" | "remove" | "update"

interface Props {
  engine: EngineClient
  /** The saved way to change; none to add one. */
  id?: number
  onClose(): void
}

const BLANK_OTHER: EnginePayWayDraft = { kind: "other", label: "", details: "" }

/**
 * A way to pay, as the web's editor adds or changes one: Bank or Something else, then its form, a
 * country or an app picked from a list, and the question before a saved way is removed or changed.
 * The page checks each field, and Save publishes the account's ways with no passkey.
 */
export function PayWaySheet({ engine, id, onClose }: Props) {
  const store = engine.store("payWays")
  const ways = useSyncExternalStore(store.subscribe, store.get)
  const saved = id === undefined ? undefined : ways?.ways.find((way) => way.id === id)
  const [opened] = useState(() => saved?.draft)
  const [draft, setDraft] = useState<EnginePayWayDraft | undefined>(opened)
  const [step, setStep] = useState<Step>(opened ? "form" : "choose")
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({})
  const [failure, setFailure] = useState<string>()
  const [busy, setBusy] = useState(false)
  const country = draft?.kind === "bank" ? draft.country : ""
  const bankFormats = useEngineReply(engine, "bankFormats", country ? { country } : undefined)
  const formats = bankFormats.value ?? []
  // The way's format where its country offers it, else the country's first, as `draftInCountry`.
  const shown: EnginePayWayDraft | undefined =
    draft?.kind === "bank" && !formats.some((f) => f.id === draft.format)
      ? { ...draft, format: formats[0]?.id ?? "" }
      : draft

  // A sheet closed mid-save would hide a failure, so no step closes until the save settles.
  const close = busy ? undefined : onClose
  const go = (next: Step) => {
    setFailure(undefined)
    setStep(next)
  }
  const edit = (next: EnginePayWayDraft) => {
    // The save holds the draft it was given, and closes the sheet: a later edit would be lost.
    if (busy) return
    setDraft(next)
    setProblems({})
  }
  /** Runs a save or a remove: busy while it publishes, its failure in words, then `done`. */
  const publish = async <T,>(
    reply: Promise<{ ok: true; value: T } | { ok: false; failure: EngineFailure }>,
    done: (value: T) => void,
  ) => {
    setBusy(true)
    setFailure(undefined)
    const settled = await reply
    setBusy(false)
    if (settled.ok) done(settled.value)
    else setFailure(failureWords(settled.failure, { ...failureCopy, fallback: copy.notSaved }))
  }
  const save = () =>
    shown &&
    publish(
      engine.request("savePayWay", { draft: shown, ...(id !== undefined && { id }) }),
      (result) => {
        if ("full" in result) return setFailure(copy.full)
        if (!("problems" in result)) return onClose()
        setProblems(result.problems)
        go("form")
      },
    )
  const remove = () => id !== undefined && publish(engine.request("removePayWay", { id }), onClose)
  const submit = () => {
    if (!saved) return void save()
    if (JSON.stringify(shown) === JSON.stringify(opened)) return onClose()
    go("update")
  }
  const failed = failure && <Text tone="bad">{failure}</Text>
  // A bank way saves only in one of its country's formats, as the web dims Add on a missing field.
  const unformatted = shown?.kind === "bank" && !shown.format
  const appName = (app: string) => ways?.apps.find((a) => a.id === app)?.name ?? app

  if (step === "choose" || !draft)
    return (
      <Sheet onClose={close}>
        <SheetHead title={copy.addWay} />
        <View style={styles.rows}>
          <ListRow
            leading={<Disc icon="bank" shape="tile" size={size.optionMark} />}
            title={copy.bank}
            onPress={() => {
              edit({
                kind: "bank",
                country: ways?.defaultCountry ?? "",
                format: "",
                name: "",
                fields: {},
              })
              go("form")
            }}
          />
          <ListRow
            leading={<Disc icon="plus" shape="tile" size={size.optionMark} />}
            title={copy.somethingElse}
            onPress={() => {
              edit({ kind: "app", app: ways?.defaultApp ?? "", handle: "" })
              go("form")
            }}
          />
        </View>
      </Sheet>
    )

  if (step === "country")
    return (
      <Sheet onClose={close}>
        <SheetHead title={copy.country} onBack={() => go("form")} onClose={close} />
        <Picker
          items={(ways?.countries ?? []).map(({ code, name }) => ({ id: code, name }))}
          search={copy.pickCountry}
          onPick={(code) => {
            if (draft.kind === "bank") edit({ ...draft, country: code })
            go("form")
          }}
        />
      </Sheet>
    )

  if (step === "app")
    return (
      <Sheet onClose={close}>
        <SheetHead title={copy.app} onBack={() => go("form")} onClose={close} />
        <Picker
          items={(ways?.apps ?? []).map(({ id: app, name }) => ({ id: app, name }))}
          search={copy.searchMethods}
          last={{ id: "other", name: copy.addMethod }}
          onPick={(app) => {
            edit(
              app === "other"
                ? BLANK_OTHER
                : { kind: "app", app, handle: draft.kind === "app" ? draft.handle : "" },
            )
            go("form")
          }}
        />
      </Sheet>
    )

  if (step === "remove" || step === "update") {
    const removing = step === "remove"
    // A swipe down closes the whole sheet, so the page's sheet goes with it.
    return (
      <Sheet onClose={close}>
        <SheetHead title={removing ? copy.removeTitle : copy.updateTitle} />
        <Text tone="secondary" align="center">
          {removing ? copy.removeBody : copy.updateBody}
        </Text>
        {failed}
        <View style={styles.buttons}>
          <View style={styles.half}>
            <Button
              buttonStyle="secondary"
              title={copy.cancel}
              isDisabled={busy}
              onPress={() => go("form")}
            />
          </View>
          <View style={styles.half}>
            <Button
              {...(removing && { buttonStyle: "danger" as const })}
              title={removing ? copy.remove : copy.confirmUpdate}
              busy={busy}
              onPress={() => void (removing ? remove() : save())}
            />
          </View>
        </View>
      </Sheet>
    )
  }

  // Each code is front-core's `PayFieldProblem`, which the web words from the same copy.
  const problem = (key: string) => {
    const code = problems[key]
    return code && code in copy.problems
      ? copy.problems[code as keyof typeof copy.problems]
      : undefined
  }
  const title = saved ? saved.title : draft.kind === "bank" ? copy.addBank : copy.addAppTitle
  const format = shown?.kind === "bank" ? formats.find((f) => f.id === shown.format) : undefined
  return (
    <Sheet onClose={close}>
      <SheetHead
        title={title}
        onClose={close}
        {...(!saved && !busy && { onBack: () => go("choose") })}
      />
      <View style={styles.rows} pointerEvents={busy ? "none" : "auto"}>
        {draft.kind === "bank" ? (
          <>
            {!saved && (
              <ListRow
                title={copy.country}
                subtitle={
                  ways?.countries.find((c) => c.code === draft.country)?.name ?? copy.pickCountry
                }
                onPress={() => go("country")}
              />
            )}
            {problem("country") && <Text tone="bad">{problem("country")}</Text>}
            {bankFormats.failure && (
              <View style={styles.rows}>
                <Text tone="bad">{failureWords(bankFormats.failure, failureCopy)}</Text>
                <TextButton label={landingCopy.tryAgain} tone="link" onPress={bankFormats.retry} />
              </View>
            )}
            {formats.length > 1 && (
              <View style={styles.rows}>
                <Text variant="field" tone="secondary">
                  {copy.format}
                </Text>
                <ChipRow>
                  {formats.map((f) => (
                    <Chip
                      key={f.id}
                      label={f.label}
                      active={f.id === format?.id}
                      onPress={() => edit({ ...draft, format: f.id })}
                    />
                  ))}
                </ChipRow>
              </View>
            )}
            <Field
              label={copy.holder}
              value={draft.name}
              onChangeText={(name) => edit({ ...draft, name })}
              autoCapitalize="words"
              error={problem("name")}
            />
            {format?.fields.map((field) => (
              <Field
                key={field.key}
                label={field.label}
                value={draft.fields[field.key] ?? ""}
                placeholder={field.placeholder}
                autoCapitalize="characters"
                onChangeText={(value) =>
                  edit({ ...draft, fields: { ...draft.fields, [field.key]: value } })
                }
                error={problem(field.key)}
              />
            ))}
          </>
        ) : (
          <>
            {!saved && (
              <ListRow
                title={copy.app}
                subtitle={draft.kind === "app" ? appName(draft.app) : copy.somethingElse}
                onPress={() => go("app")}
              />
            )}
            {draft.kind === "app" ? (
              <Field
                label={copy.handles[draft.app as keyof typeof copy.handles] ?? appName(draft.app)}
                value={draft.handle}
                onChangeText={(handle) => edit({ ...draft, handle })}
                autoCapitalize="none"
                error={problem("handle")}
              />
            ) : (
              <>
                <Field
                  label={copy.name}
                  value={draft.label}
                  onChangeText={(label) => edit({ ...draft, label })}
                  autoCapitalize="words"
                  error={problem("label")}
                />
                <Field
                  label={copy.details}
                  value={draft.details}
                  onChangeText={(details) => edit({ ...draft, details })}
                  autoCapitalize="none"
                  multiline
                  error={problem("details")}
                />
              </>
            )}
          </>
        )}
        <NoteLine icon="info" label={copy.unchecked} />
      </View>
      {failed}
      {saved ? (
        <View style={styles.buttons}>
          <View style={styles.half}>
            <Button
              buttonStyle="secondary"
              title={copy.remove}
              isDisabled={busy}
              onPress={() => go("remove")}
            />
          </View>
          <View style={styles.half}>
            <Button
              title={copy.saveChanges}
              busy={busy}
              isDisabled={unformatted}
              onPress={submit}
            />
          </View>
        </View>
      ) : (
        <Button title={copy.add} busy={busy} isDisabled={unformatted} onPress={submit} />
      )}
    </Sheet>
  )
}

/** A list to pick one from, with a search over its names, and a row that stays whatever is typed. */
function Picker({
  items,
  search,
  last,
  onPick,
}: {
  items: readonly { id: string; name: string }[]
  search: string
  last?: { id: string; name: string }
  onPick(id: string): void
}) {
  const [typed, setTyped] = useState("")
  const q = typed.trim().toLowerCase()
  const shown = q ? items.filter((item) => item.name.toLowerCase().includes(q)) : items
  return (
    <View style={styles.rows}>
      <Field label={search} pill value={typed} onChangeText={setTyped} placeholder={search} />
      {shown.map((item) => (
        <ListRow key={item.id} title={item.name} onPress={() => onPick(item.id)} />
      ))}
      {last && (
        <ListRow
          leading={<Disc icon="plus" shape="tile" size={size.optionMark} />}
          title={last.name}
          onPress={() => onPick(last.id)}
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  rows: { gap: space[8] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
