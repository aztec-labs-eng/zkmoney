import { useMemo, useRef, type ReactNode } from "react"
import { Icon, InfoBox } from "@obsidion/web-ds"
import {
  BANK_FORMATS,
  bankFormatsFor,
  type BankFieldKey,
  type BankFormatId,
  type PayMethodField,
  type PayMethodProblems,
} from "@obsidion/front-core"
import {
  bankEntry,
  typeBankField,
  type BankEntry,
} from "@obsidion/wallet-features/flows/payDetails/bankEntry"
import {
  draftInCountry,
  type PayWayDraft,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { AppField, type AppChoice } from "../AppField/AppField"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import { countryOptions } from "./countryOptions"
import styles from "./PayWayForm.module.css"

interface Typing {
  inputMode?: "numeric"
  autoComplete?: "name"
  autoCapitalize?: "words" | "characters"
  entry?: BankEntry
  placeholder?: string
  multiline?: boolean
}

const OWN_NAME: Typing = { autoComplete: "name", autoCapitalize: "words" }

function bankTyping(key: BankFieldKey, format: BankFormatId, country: string): Typing {
  const entry = bankEntry(key, format, country)
  if (key === "iban" || key === "bic" || key === "ifsc")
    return { autoCapitalize: "characters", entry }
  if (key === "bankName") return { autoCapitalize: "words" }
  if (key === "account" && format === "czLocal") return {}
  return { inputMode: "numeric", entry }
}

export function PayWayForm({
  draft,
  problems,
  onChange,
  shake,
  onShaken,
  saved = false,
}: {
  draft: PayWayDraft
  problems: PayMethodProblems
  onChange: (draft: PayWayDraft) => void
  shake?: PayMethodField
  onShaken?: () => void
  saved?: boolean
}) {
  const focus = (el: HTMLElement | null) => el?.focus()
  const caret = useRef<{ input: HTMLInputElement; at: number } | undefined>(undefined)
  useDomLayoutEffect(() => {
    const placed = caret.current
    caret.current = undefined
    if (placed && document.activeElement === placed.input)
      placed.input.setSelectionRange(placed.at, placed.at)
  })
  const box = (key: PayMethodField) => ({
    "data-shake": shake === key || undefined,
    "onAnimationEnd": onShaken,
  })
  const countries = useMemo(() => countryOptions(navigator.languages), [])
  const problem = (field: PayMethodField) => {
    const found = problems[field]
    return found && copy.problems[found]
  }

  const field = (
    key: PayMethodField,
    label: string,
    value: string,
    set: (value: string) => void,
    typing: Typing = {},
  ) => (
    <div key={key} className={`zkm-field${problem(key) ? " zkm-field--error" : ""}`}>
      <span className="zkm-field__label">{label}</span>
      <label className="zkm-field__box" {...box(key)}>
        {typing.multiline ? (
          <textarea
            ref={shake === key ? focus : undefined}
            className={`zkm-field__input ${styles.multiline}`}
            aria-label={label}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={typing.placeholder}
            value={value}
            onChange={(e) => set(e.target.value)}
          />
        ) : (
          <input
            ref={shake === key ? focus : undefined}
            className="zkm-field__input"
            aria-label={label}
            inputMode={typing.inputMode}
            autoComplete={typing.autoComplete ?? "off"}
            autoCorrect="off"
            autoCapitalize={typing.autoCapitalize ?? "none"}
            spellCheck={false}
            placeholder={typing.placeholder ?? typing.entry?.placeholder}
            value={value}
            onChange={(e) => {
              const { entry } = typing
              if (!entry) return set(e.target.value)
              const typed = e.target.value
              const next = typeBankField(
                entry,
                value,
                typed,
                e.target.selectionStart ?? typed.length,
              )
              caret.current = { input: e.target, at: next.caret }
              set(next.text)
            }}
          />
        )}
      </label>
      {problem(key) && <span className="zkm-field__error">{problem(key)}</span>}
    </div>
  )

  const select = (
    label: string,
    value: string,
    set: (value: string) => void,
    options: ReactNode,
    key?: PayMethodField,
  ) => (
    <div className="zkm-field">
      <span className="zkm-field__label">{label}</span>
      <label className={`zkm-field__box ${styles.select}`} {...(key && box(key))}>
        <select
          ref={key && shake === key ? focus : undefined}
          aria-label={label}
          value={value}
          onChange={(e) => set(e.target.value)}
        >
          {options}
        </select>
        <Icon name="chevron-down" size={16} color="var(--text-primary)" />
      </label>
    </div>
  )

  const unchecked = <InfoBox>{copy.unchecked}</InfoBox>
  const pickApp = (app: AppChoice) =>
    onChange(
      app === "other"
        ? { kind: "other", label: "", details: "" }
        : { kind: "app", app, handle: draft.kind === "app" ? draft.handle : "" },
    )

  if (draft.kind === "app")
    return (
      <div className="ww-request-form">
        {!saved && <AppField value={draft.app} onChange={pickApp} />}
        {field("handle", copy.handles[draft.app], draft.handle, (handle) =>
          onChange({ ...draft, handle }),
        )}
        {unchecked}
      </div>
    )

  if (draft.kind === "other")
    return (
      <div className="ww-request-form">
        {!saved && <AppField value="other" onChange={pickApp} />}
        {field("label", copy.name, draft.label, (label) => onChange({ ...draft, label }), {
          autoCapitalize: "words",
        })}
        {field(
          "details",
          copy.details,
          draft.details,
          (details) => onChange({ ...draft, details }),
          { multiline: true },
        )}
        {unchecked}
      </div>
    )

  const formats = bankFormatsFor(draft.country)
  return (
    <div className="ww-request-form">
      {!saved &&
        select(
          copy.country,
          draft.country,
          (country) => onChange(draftInCountry(draft, country)),
          <>
            {!draft.country && <option value="">{copy.pickCountry}</option>}
            {countries.map(({ code, name }) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </>,
          "country",
        )}
      {problem("country") && <span className="zkm-field__error">{problem("country")}</span>}
      {formats.length > 1 &&
        select(
          copy.format,
          draft.format,
          (format) => onChange({ ...draft, format: format as typeof draft.format }),
          formats.map((format) => (
            <option key={format} value={format}>
              {copy.formats[format as keyof typeof copy.formats]}
            </option>
          )),
        )}
      {field("name", copy.holder, draft.name, (name) => onChange({ ...draft, name }), OWN_NAME)}
      {draft.country &&
        BANK_FORMATS[draft.format].fields.map(({ key }) =>
          field(
            key,
            copy.fields[key],
            draft.fields[key] ?? "",
            (value) => onChange({ ...draft, fields: { ...draft.fields, [key]: value } }),
            bankTyping(key, draft.format, draft.country),
          ),
        )}
      {unchecked}
    </div>
  )
}
