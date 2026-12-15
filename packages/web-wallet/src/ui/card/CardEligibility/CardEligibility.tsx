import { PrimaryGradientButton } from "@obsidion/web-ds"
import { useStore } from "@obsidion/front-core/react"
import copy from "@obsidion/wallet-features/card/card.copy"
import { fmt } from "../../../lib/fmt"
import type { CardFlow } from "@obsidion/wallet-features/flows/card/cardFlow"
import { countryNames } from "../../parts/countryNames"
import { COUNTRY_CODES } from "@obsidion/wallet-features/card/countries"
import styles from "../CardScreen/CardScreen.module.css"

/** The first screens: where the user lives, and whether cards are offered there. */
export function CardEligibility({ flow }: { flow: CardFlow }) {
  const ui = useStore(flow.state)
  const name = countryNames(navigator.languages)
  const country = ui.country ? name(ui.country) : ""
  if (ui.eligibility === "available") {
    return (
      <div className={styles.stack}>
        <h2 className={styles.title}>{fmt(copy.eligibility.availableTitle, { country })}</h2>
        <ul className={styles.steps}>
          {copy.eligibility.points.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
        <p className={styles.muted}>{copy.eligibility.kycNote}</p>
        <PrimaryGradientButton
          title={copy.eligibility.start}
          onClick={flow.begin}
          testId="card-start"
        />
      </div>
    )
  }
  if (ui.eligibility === "unavailable") {
    return (
      <div className={styles.stack}>
        <h2 className={styles.title}>{fmt(copy.eligibility.waitlistTitle, { country })}</h2>
        <p className={styles.muted}>{copy.eligibility.waitlistBody}</p>
        <PrimaryGradientButton
          title={copy.eligibility.another}
          buttonStyle="secondary"
          onClick={() => flow.chooseCountry(undefined)}
        />
      </div>
    )
  }
  return (
    <div className={styles.stack}>
      <h2 className={styles.title}>{copy.eligibility.heroTitle}</h2>
      <p className={styles.muted}>{copy.eligibility.heroBody}</p>
      <div className="zkm-field">
        <span className="zkm-field__label">{copy.eligibility.country}</span>
        <label className={`zkm-field__box ${styles.select}`}>
          <select
            value={ui.country ?? ""}
            onChange={(e) => flow.chooseCountry(e.target.value || undefined)}
            data-testid="card-country"
          >
            <option value="">{copy.eligibility.choose}</option>
            {[...COUNTRY_CODES]
              .sort((a, b) => name(a).localeCompare(name(b)))
              .map((code) => (
                <option key={code} value={code}>
                  {name(code)}
                </option>
              ))}
          </select>
        </label>
      </div>
      <PrimaryGradientButton
        title={copy.eligibility.check}
        isDisabled={!ui.country}
        onClick={flow.checkCountry}
        testId="card-check"
      />
    </div>
  )
}
