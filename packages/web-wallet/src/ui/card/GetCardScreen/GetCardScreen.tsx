import { useState } from "react"
import { Icon, InfoBox, ListRow, PageHeader, PrimaryGradientButton } from "@obsidion/web-ds"
import card from "@obsidion/wallet-features/card/card.copy"
import { fmt } from "../../../lib/fmt"
import { countryNames } from "../../parts/countryNames"
import { ApplyScreen } from "../ApplyScreen/ApplyScreen"
import { useCard } from "../CardContext"
import copy from "./GetCardScreen.copy"
import styles from "./GetCardScreen.module.css"

/** Countries the picker offers: ISO 3166 codes. The Card System decides which are eligible. */
const COUNTRIES = [
  "AT",
  "AU",
  "BE",
  "BR",
  "CA",
  "CH",
  "CZ",
  "DE",
  "DK",
  "ES",
  "FI",
  "FR",
  "GB",
  "IE",
  "IT",
  "MX",
  "NL",
  "NO",
  "PL",
  "PT",
  "SE",
  "US",
] as const

type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "failed" }
  | {
      status: "answered"
      eligible: boolean
    }

/** Step 1 of the application: the country check, then the details step for an eligible country. */
export function GetCardScreen() {
  const { controller } = useCard()
  const [country, setCountry] = useState("")
  const [check, setCheck] = useState<Check>({ status: "idle" })
  const [applying, setApplying] = useState(false)
  const nameOf = countryNames(navigator.languages)

  const run = () => {
    setCheck({ status: "checking" })
    controller.eligibility(country).then(
      (eligible) => setCheck({ status: "answered", eligible }),
      () => setCheck({ status: "failed" }),
    )
  }
  const another = () => setCheck({ status: "idle" })

  if (applying) return <ApplyScreen country={country} onBack={() => setApplying(false)} />

  if (check.status === "answered") {
    const name = nameOf(country)
    return check.eligible ? (
      <div className={styles.stack}>
        <PageHeader title={fmt(card.get.available, { country: name })} />
        {card.get.perks.map((perk) => (
          <ListRow
            key={perk}
            title={perk}
            subtitle=""
            leading={<Icon name="check-circle" size={20} />}
          />
        ))}
        <PrimaryGradientButton title={card.get.start} onClick={() => setApplying(true)} />
        <PrimaryGradientButton title={card.get.another} buttonStyle="secondary" onClick={another} />
      </div>
    ) : (
      <div className={styles.stack}>
        <PageHeader title={fmt(card.get.unavailable, { country: name })} />
        <PrimaryGradientButton title={card.get.another} buttonStyle="secondary" onClick={another} />
      </div>
    )
  }

  return (
    <div className={styles.stack}>
      <PageHeader title={card.get.title} />
      <p>{card.get.lead}</p>
      <label className="zkm-field">
        <span className="zkm-field__label">{card.get.country}</span>
        <span className={`zkm-field__box ${styles.select}`}>
          <select
            aria-label={card.get.country}
            value={country}
            onChange={(e) => setCountry(e.target.value)}
          >
            <option value="">{copy.choose}</option>
            {COUNTRIES.map((code) => (
              <option key={code} value={code}>
                {nameOf(code)}
              </option>
            ))}
          </select>
          <Icon name="chevron-down" size={16} color="var(--text-primary)" />
        </span>
      </label>
      {check.status === "failed" && <InfoBox tone="alert">{copy.failed}</InfoBox>}
      <PrimaryGradientButton
        title={check.status === "checking" ? copy.checking : card.get.check}
        isDisabled={!country}
        isLoading={check.status === "checking"}
        onClick={run}
      />
    </div>
  )
}
