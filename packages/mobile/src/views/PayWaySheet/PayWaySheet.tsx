import type {
  EngineBankFormat,
  EngineFailure,
  EnginePayWayDraft,
} from "@obsidion/mobile-engine/protocol"
import { useRef, useState, useSyncExternalStore } from "react"
import { StyleSheet, View } from "react-native"
import {
  Announced,
  Button,
  Chip,
  ChipRow,
  Disc,
  Field,
  GradientSpinner,
  ListRow,
  NoteLine,
  Sheet,
  SheetHead,
  Text,
  size,
  space,
} from "@obsidion/mobile-ds"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { useEngineReply } from "../../hooks/useEngineReply"
import type { EngineClient } from "../../logic/engineClient/engineClient"
import { failureWords } from "../../logic/failure/failure"
import { FailureMessage } from "../FailureMessage/FailureMessage"
import { copy as failureCopy } from "../FailureMessage/FailureMessage.copy"
import { copy as sheetCopy } from "./PayWaySheet.copy"

type Step = "choose" | "form" | "country" | "app" | "remove" | "update"

interface Props {
  engine: EngineClient
  /** The saved way to change; none to add one. */
  id?: number
  onClose(): void
}

const BLANK_OTHER: EnginePayWayDraft = { kind: "other", label: "", details: "" }

/** Missing required fields checked before asking to confirm an edit. */
function missingProblems(
  draft: EnginePayWayDraft,
  format: EngineBankFormat | undefined,
): Record<string, string> {
  const missing: Record<string, string> = {}
  if (draft.kind === "bank") {
    if (!draft.country) missing.country = "required"
    if (!draft.name.trim()) missing.name = "required"
    for (const field of format?.fields ?? []) {
      if (!field.optional && !(draft.fields[field.key] ?? "").trim()) {
        missing[field.key] = "required"
      }
    }
  } else if (draft.kind === "app") {
    if (!draft.handle.trim()) missing.handle = "required"
  } else {
    if (!draft.label.trim()) missing.label = "required"
    if (!draft.details.trim()) missing.details = "required"
  }
  return missing
}

/**
 * A way to pay, as the web's editor adds or changes one: Bank or Something else, then its form, a
 * country or an app picked from a list, and the question before a saved way is removed or changed.
 * The page checks each field, and Save publishes the account's ways with no passkey.
 */
export function PayWaySheet({ engine, id, onClose }: Props) {
  const store = engine.store("payWays")
  const ways = useSyncExternalStore(store.subscribe, store.get)
  const editing = id !== undefined
  const saved = editing ? ways?.ways.find((way) => way.id === id) : undefined
  const [opened] = useState(() => saved && { draft: saved.draft, title: saved.title })
  const [draft, setDraft] = useState<EnginePayWayDraft | undefined>(opened?.draft)
  const [step, setStep] = useState<Step>(opened?.draft ? "form" : "choose")
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>({})
  const [failure, setFailure] = useState<string | EngineFailure>()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const country = draft?.kind === "bank" ? draft.country : ""
  const bankFormats = useEngineReply(engine, "bankFormats", country ? { country } : undefined)
  const formats = bankFormats.value ?? []
  const loadingFormats = !!country && bankFormats.value === undefined && !bankFormats.failure
  // The way's format where its country offers it, else the country's first, as `draftInCountry`.
  // Also fill in `defaultApp` once `payWays` loads if Something else was tapped before hydration.
  const shown: EnginePayWayDraft | undefined =
    draft?.kind === "bank" && !formats.some((f) => f.id === draft.format)
      ? { ...draft, format: formats[0]?.id ?? "" }
      : draft?.kind === "app" && !draft.app && ways?.defaultApp
      ? { ...draft, app: ways.defaultApp }
      : draft
  const format = shown?.kind === "bank" ? formats.find((f) => f.id === shown.format) : undefined

  // A sheet closed mid-save would hide a failure, so no step closes until the save settles.
  const close = busy ? undefined : onClose
  const go = (next: Step) => {
    if (busyRef.current) return
    setFailure(undefined)
    setStep(next)
  }
  const edit = (next: EnginePayWayDraft) => {
    // The save holds the draft it was given, and closes the sheet: a later edit would be lost.
    if (busyRef.current) return
    setDraft(next)
    setProblems({})
  }
  /** Runs a save or a remove once at a time: busy while it publishes, its failure in words, then `done`. */
  const publish = async <T,>(
    run: () => Promise<{ ok: true; value: T } | { ok: false; failure: EngineFailure }>,
    done: (value: T) => void,
  ) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setFailure(undefined)
    try {
      const settled = await run()
      if (settled.ok) done(settled.value)
      else setFailure(settled.failure)
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const save = () =>
    shown &&
    publish(
      () => engine.request("savePayWay", { draft: shown, ...(id !== undefined && { id }) }),
      (result) => {
        if ("full" in result) return setFailure(copy.full)
        if (!("problems" in result)) return onClose()
        setProblems(result.problems)
        setStep("form")
      },
    )
  const remove = () =>
    id !== undefined && publish(() => engine.request("removePayWay", { id }), onClose)
  const submit = () => {
    if (!shown) return
    if (!editing) return void save()
    if (JSON.stringify(shown) === JSON.stringify(opened?.draft)) return onClose()
    const missing = missingProblems(shown, format)
    if (Object.keys(missing).length > 0) return setProblems(missing)
    go("update")
  }
  const failed =
    typeof failure === "string" ? (
      <Announced tone="bad">{failure}</Announced>
    ) : (
      failure && (
        <FailureMessage
          failure={failure}
          reports={engine.reports}
          words={failureWords(failure, { ...failureCopy, fallback: copy.notSaved })}
        />
      )
    )
  // A bank way saves only in one of its country's formats, and an app way needs a resolved app id.
  const unformatted =
    (shown?.kind === "bank" && !shown.format) || (shown?.kind === "app" && !shown.app)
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
  const title = editing
    ? opened?.title ?? saved?.title ?? (draft.kind === "bank" ? copy.bankTitle : copy.appTitle)
    : draft.kind === "bank"
    ? copy.addBank
    : copy.addAppTitle
  const activeDraft = shown ?? draft
  const countryProblem = problem("country")
  return (
    <Sheet onClose={close}>
      <SheetHead
        title={title}
        onClose={close}
        {...(!editing && !busy && { onBack: () => go("choose") })}
      />
      <View
        style={styles.rows}
        pointerEvents={busy ? "none" : "auto"}
        accessibilityElementsHidden={busy}
        importantForAccessibility={busy ? "no-hide-descendants" : "auto"}
      >
        {activeDraft.kind === "bank" ? (
          <>
            {!editing && (
              <ListRow
                title={copy.country}
                subtitle={
                  ways?.countries.find((c) => c.code === activeDraft.country)?.name ??
                  copy.pickCountry
                }
                onPress={() => go("country")}
              />
            )}
            {countryProblem && (
              <Announced variant="caption" tone="bad">
                {countryProblem}
              </Announced>
            )}
            {loadingFormats && (
              <View style={styles.loading}>
                <GradientSpinner size={24} />
              </View>
            )}
            {bankFormats.failure && (
              <FailureMessage
                failure={bankFormats.failure}
                reports={engine.reports}
                onRetry={bankFormats.retry}
              />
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
                      onPress={() => edit({ ...activeDraft, format: f.id })}
                    />
                  ))}
                </ChipRow>
              </View>
            )}
            <Field
              label={copy.holder}
              value={activeDraft.name}
              onChangeText={(name) => edit({ ...activeDraft, name })}
              autoCapitalize="words"
              error={problem("name")}
            />
            {format?.fields.map((field) => (
              <Field
                key={field.key}
                label={field.label}
                value={activeDraft.fields[field.key] ?? ""}
                placeholder={field.placeholder}
                autoCapitalize="characters"
                onChangeText={(value) =>
                  edit({ ...activeDraft, fields: { ...activeDraft.fields, [field.key]: value } })
                }
                error={problem(field.key)}
              />
            ))}
          </>
        ) : (
          <>
            {!editing && (
              <ListRow
                title={copy.app}
                subtitle={
                  activeDraft.kind === "app" ? appName(activeDraft.app) : copy.somethingElse
                }
                onPress={() => go("app")}
              />
            )}
            {activeDraft.kind === "app" ? (
              <Field
                label={
                  copy.handles[activeDraft.app as keyof typeof copy.handles] ??
                  appName(activeDraft.app)
                }
                value={activeDraft.handle}
                onChangeText={(handle) => edit({ ...activeDraft, handle })}
                autoCapitalize="none"
                error={problem("handle")}
              />
            ) : (
              <>
                <Field
                  label={copy.name}
                  value={activeDraft.label}
                  onChangeText={(label) => edit({ ...activeDraft, label })}
                  autoCapitalize="words"
                  error={problem("label")}
                />
                <Field
                  label={copy.details}
                  value={activeDraft.details}
                  onChangeText={(details) => edit({ ...activeDraft, details })}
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
      {editing ? (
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
      {shown.length === 0 && !last && (
        <Text tone="secondary" align="center">
          {sheetCopy.noMatches}
        </Text>
      )}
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
  loading: { alignItems: "center", paddingVertical: space[8] },
  buttons: { flexDirection: "row", gap: space[12] },
  half: { flex: 1 },
})
