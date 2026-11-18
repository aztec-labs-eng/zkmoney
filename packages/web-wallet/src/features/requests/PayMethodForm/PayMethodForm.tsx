import { useState } from "react"
import {
  parsePayMethod,
  type AppKind,
  type CryptoNetwork,
  type PayFieldProblem,
  type PayMethod,
  type PayMethodField,
  type PayMethodInput,
} from "@obsidion/front-core"
import { DestructiveActionButton, Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import { countryOptions, localeCountry } from "./countries"
import copy from "./PayMethodForm.copy"
import styles from "./PayMethodForm.module.css"

type PayKind = PayMethod["kind"]
type Values = Record<PayMethodField | "network", string>

const NETWORKS: readonly CryptoNetwork[] = ["evm", "bitcoin", "solana"]

const FIELDS: Record<PayKind, readonly PayMethodField[]> = {
  iban: ["name", "iban", "bic"],
  usBank: ["name", "routing", "account"],
  bank: ["name", "country", "details"],
  revolut: ["handle"],
  venmo: ["handle"],
  paypal: ["handle"],
  crypto: ["address"],
  other: ["label", "details"],
}

function valuesOf(method: PayMethod | undefined, locale: string): Values {
  const values: Values = {
    name: "",
    iban: "",
    bic: "",
    routing: "",
    account: "",
    country: localeCountry(locale),
    details: "",
    handle: "",
    address: "",
    label: "",
    network: "evm",
  }
  for (const [field, value] of Object.entries(method ?? {})) {
    if (field in values && typeof value === "string") values[field as keyof Values] = value
  }
  return values
}

function inputOf(kind: PayKind, v: Values): PayMethodInput {
  switch (kind) {
    case "iban":
      return { kind, name: v.name, iban: v.iban, bic: v.bic }
    case "usBank":
      return { kind, name: v.name, routing: v.routing, account: v.account }
    case "bank":
      return { kind, name: v.name, country: v.country, details: v.details }
    case "revolut":
    case "venmo":
    case "paypal":
      return { kind, handle: v.handle }
    case "crypto":
      return { kind, network: v.network as CryptoNetwork, address: v.address }
    case "other":
      return { kind, label: v.label, details: v.details }
  }
}

function fieldText(kind: PayKind, field: PayMethodField): { label: string; placeholder?: string } {
  switch (field) {
    case "handle":
      return {
        label: copy.handle[kind as AppKind],
        placeholder: copy.handlePlaceholder[kind as AppKind],
      }
    case "details":
      return kind === "other"
        ? { label: copy.otherDetails, placeholder: copy.otherDetailsPlaceholder }
        : { label: copy.details, placeholder: copy.detailsPlaceholder }
    case "name":
      return { label: copy.name, placeholder: copy.namePlaceholder }
    case "iban":
      return { label: copy.iban, placeholder: copy.ibanPlaceholder }
    case "bic":
      return { label: copy.bic, placeholder: copy.bicPlaceholder }
    case "routing":
      return { label: copy.routing, placeholder: copy.routingPlaceholder }
    case "account":
      return { label: copy.account, placeholder: copy.accountPlaceholder }
    case "label":
      return { label: copy.label, placeholder: copy.labelPlaceholder }
    case "address":
      return { label: copy.address }
    case "country":
      return { label: copy.country }
  }
}

function problemText(field: PayMethodField, problem: PayFieldProblem | undefined) {
  if (problem === "required") return copy.required
  if (problem === "tooLong") return copy.tooLong
  if (problem === "invalid") return copy.invalid[field as keyof typeof copy.invalid]
  return undefined
}

/**
 * One way to get paid, typed and checked the way its bank or network checks it. `onSave` gets the
 * method to store under `id`; an edited one also offers `onRemove`.
 */
export function PayMethodForm({
  kind,
  method,
  id,
  saving,
  error,
  onSave,
  onRemove,
}: {
  kind: PayKind
  method?: PayMethod
  id: number
  saving: boolean
  /** Why the last save failed. */
  error?: string
  onSave: (method: PayMethod) => void
  onRemove?: (id: number) => void
}) {
  const locale = navigator.language
  const [values, setValues] = useState(() => valuesOf(method, locale))
  const [problems, setProblems] = useState<Partial<Record<PayMethodField, PayFieldProblem>>>({})
  const set = (field: keyof Values) => (value: string) =>
    setValues((v) => ({ ...v, [field]: value }))
  const submit = () => {
    if (saving) return
    const parsed = parsePayMethod(id, inputOf(kind, values))
    if ("problems" in parsed) {
      setProblems(parsed.problems)
      return
    }
    setProblems({})
    onSave(parsed.method)
  }

  return (
    <div className={styles.form}>
      {kind === "crypto" && (
        <SelectField
          label={copy.network}
          value={values.network}
          onChange={set("network")}
          options={NETWORKS.map((n) => ({ value: n, label: copy.networks[n] }))}
        />
      )}
      {FIELDS[kind].map((field) =>
        field === "country" ? (
          <SelectField
            key={field}
            label={copy.country}
            value={values.country}
            onChange={set("country")}
            options={[
              { value: "", label: copy.countryPick },
              ...countryOptions(locale).map((c) => ({ value: c.code, label: c.name })),
            ]}
            error={problemText(field, problems[field])}
          />
        ) : (
          <TextField
            key={field}
            {...fieldText(kind, field)}
            value={values[field]}
            onChange={set(field)}
            error={problemText(field, problems[field])}
            onSubmit={submit}
          />
        ),
      )}
      {error && (
        <span className={styles.error} role="alert">
          {error}
        </span>
      )}
      <PrimaryGradientButton title={copy.save} isLoading={saving} onClick={submit} />
      {onRemove && !saving && (
        <DestructiveActionButton title={copy.remove} onClick={() => onRemove(id)} />
      )}
    </div>
  )
}

function SelectField({
  label,
  value,
  onChange,
  options,
  error,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: readonly { value: string; label: string }[]
  error?: string
}) {
  return (
    <label className={`zkm-field${error ? " zkm-field--error" : ""}`}>
      <span className="zkm-field__label">{label}</span>
      <span className={`zkm-field__box ${styles.select}`}>
        <select value={value} onChange={(e) => onChange(e.target.value)}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <Icon name="chevron-down" size={16} color="var(--text-primary)" />
      </span>
      {error && <span className="zkm-field__error">{error}</span>}
    </label>
  )
}
