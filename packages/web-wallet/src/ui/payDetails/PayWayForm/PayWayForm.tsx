import { useMemo, type ReactNode } from "react"
import { Icon } from "@obsidion/web-ds"
import {
  BANK_FORMATS,
  PAY_APP_IDS,
  bankFormatsFor,
  type PayMethodField,
  type PayMethodProblems,
} from "@obsidion/front-core"
import {
  draftInCountry,
  type PayWayDraft,
} from "@obsidion/wallet-features/flows/payDetails/payWays"
import waysCopy from "@obsidion/wallet-features/payDetails/payWays.copy"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { countryOptions } from "./countryOptions"
import styles from "./PayWayForm.module.css"

/** The fields of one way to pay: a bank account in its country's format, or an app's handle. */
export function PayWayForm({
  draft,
  problems,
  onChange,
  shake,
  onShaken,
}: {
  draft: PayWayDraft
  problems: PayMethodProblems
  onChange: (draft: PayWayDraft) => void
  /** A field still empty that Save points at: it shakes and takes focus. */
  shake?: PayMethodField
  onShaken?: () => void
}) {
  const focus = (el: HTMLElement | null) => el?.focus()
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
  ) => (
    <label key={key} className={`zkm-field${problem(key) ? " zkm-field--error" : ""}`}>
      <span className="zkm-field__label">{label}</span>
      <span className="zkm-field__box" {...box(key)}>
        <input
          ref={shake === key ? focus : undefined}
          className="zkm-field__input"
          aria-label={label}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </span>
      {problem(key) && <span className="zkm-field__error">{problem(key)}</span>}
    </label>
  )

  const select = (
    label: string,
    value: string,
    set: (value: string) => void,
    options: ReactNode,
    key?: PayMethodField,
  ) => (
    <label className="zkm-field">
      <span className="zkm-field__label">{label}</span>
      <span className={`zkm-field__box ${styles.select}`} {...(key && box(key))}>
        <select
          ref={key && shake === key ? focus : undefined}
          aria-label={label}
          value={value}
          onChange={(e) => set(e.target.value)}
        >
          {options}
        </select>
        <Icon name="chevron-down" size={16} color="var(--text-primary)" />
      </span>
    </label>
  )

  if (draft.kind === "app")
    return (
      <div className="ww-request-form">
        {select(
          copy.app,
          draft.app,
          (app) => onChange({ ...draft, app: app as typeof draft.app }),
          PAY_APP_IDS.map((app) => (
            <option key={app} value={app}>
              {waysCopy.apps[app]}
            </option>
          )),
        )}
        {field("handle", copy.handle, draft.handle, (handle) => onChange({ ...draft, handle }))}
      </div>
    )

  const formats = bankFormatsFor(draft.country)
  return (
    <div className="ww-request-form">
      {select(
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
      {field("name", copy.holder, draft.name, (name) => onChange({ ...draft, name }))}
      {draft.country &&
        BANK_FORMATS[draft.format].fields.map(({ key }) =>
          field(key, copy.fields[key], draft.fields[key] ?? "", (value) =>
            onChange({ ...draft, fields: { ...draft.fields, [key]: value } }),
          ),
        )}
    </div>
  )
}
