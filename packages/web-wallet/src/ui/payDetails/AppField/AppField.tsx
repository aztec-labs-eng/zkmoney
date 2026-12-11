import { useRef, useState } from "react"
import { Icon, IconCircle, LogoTile } from "@obsidion/web-ds"
import { PAY_APP_IDS, type PayApp } from "@obsidion/front-core"
import waysCopy from "@obsidion/wallet-features/payDetails/payWays.copy"
import copy from "@obsidion/wallet-features/payDetails/PayWaysEditor/PayWaysEditor.copy"
import { PickerMenu } from "../../parts/PickerMenu/PickerMenu"
import { payAppLogo } from "../../parts/payAppLogos"
import styles from "./AppField.module.css"

const APPS = [...PAY_APP_IDS].sort((a, b) => waysCopy.apps[a].localeCompare(waysCopy.apps[b]))

/** An app, or a way the user names themselves. */
export type AppChoice = PayApp | "other"

const OTHER_TILE = (size: number) => (
  <IconCircle name="add-large-line" size={size} glyphSize={size / 2} square />
)

/**
 * The app a way to pay goes through: its logo and name, picked from a searchable menu that ends
 * with Add a new method, which stays whatever the search.
 */
export function AppField({
  value,
  onChange,
}: {
  value: AppChoice
  onChange: (app: AppChoice) => void
}) {
  const [open, setOpen] = useState(false)
  const card = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const name = value === "other" ? copy.somethingElse : waysCopy.apps[value]
  return (
    <div className="zkm-field">
      <span className="zkm-field__label">{copy.app}</span>
      <div ref={card} className={styles.card}>
        <button
          ref={trigger}
          type="button"
          className={`zkm-btn-reset zkm-field__box ${styles.trigger}`}
          aria-label={copy.app}
          aria-haspopup="listbox"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {value === "other" ? (
            OTHER_TILE(24)
          ) : (
            <LogoTile name={name} src={payAppLogo(value)} size={24} />
          )}
          <span className={styles.name}>{name}</span>
          <Icon name="chevron-down" size={16} color="var(--text-primary)" />
        </button>
        {open && (
          <PickerMenu
            anchor={card}
            trigger={trigger}
            onDismiss={() => setOpen(false)}
            label={copy.app}
            searchLabel={copy.searchMethods}
            focusSearch={false}
            items={[
              ...APPS.map((app) => ({
                id: app,
                icon: <LogoTile name={waysCopy.apps[app]} src={payAppLogo(app)} />,
                title: waysCopy.apps[app],
              })),
              { id: "other", icon: OTHER_TILE(32), title: copy.addMethod, pinned: true },
            ]}
            selected={value}
            onPick={(app) => {
              setOpen(false)
              onChange(app as AppChoice)
            }}
          />
        )}
      </div>
    </div>
  )
}
