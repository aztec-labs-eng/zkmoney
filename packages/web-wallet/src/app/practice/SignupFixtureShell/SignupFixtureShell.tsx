import { Fragment, type ReactNode } from "react"
import { GradientInitialAvatar, Icon, ZkMoneyRoot } from "@obsidion/web-ds"
import "../../../../../design-system/src/styles/styles.css"
import "../../../../../design-system/src/styles/cards-modals.css"
import walletCopy from "../../../ui/AppShell/AppShell.copy"
import brandCopy from "../../../ui/brand/brand.copy"
import { BrandTile } from "../../../ui/brand/BrandTile/BrandTile"
import { PhoneIcon, type PhoneIconName } from "../../../ui/PhoneIcon"
import copy from "./SignupFixtureShell.copy"
import styles from "./SignupFixtureShell.module.css"

const brand = (
  <div className="ww-brand">
    <BrandTile />
    <span className="ww-brand__name">{brandCopy.name}</span>
  </div>
)
const menu: readonly [keyof typeof walletCopy.nav, PhoneIconName][] = [
  ["home", "home"],
  ["savings", "earn"],
  ["deposit", "coins"],
  ["send", "send"],
  ["requests", "payments-arrows"],
  ["withdraw", "tray-withdraw"],
  ["activity", "history-clock"],
  ["settings", "settings"],
]

export function SignupFixtureShell({ owner, children }: { owner: string; children: ReactNode }) {
  return (
    <ZkMoneyRoot flush>
      <div className="ww-shell">
        <div className="ww-shell__glow" aria-hidden />
        <aside className={`ww-sidebar ${styles.sidebar}`} aria-hidden>
          {brand}
          <hr className="ww-divider" />
          <div className="ww-sidebar__menu">
            {menu.map(([key, icon]) => (
              <Fragment key={key}>
                {key === "settings" && <hr className="ww-divider" />}
                <div className={`ww-nav-item ${key === "home" ? "ww-nav-item--active" : ""}`}>
                  <PhoneIcon name={icon} />
                  {walletCopy.nav[key]}
                </div>
              </Fragment>
            ))}
          </div>
          <div className="ww-nav-item">
            <PhoneIcon name="logout" />
            {walletCopy.logOut}
          </div>
        </aside>
        <main className="ww-main">
          <div className="ww-content">
            <header className={styles.top}>
              <div className={styles.mobileBrand}>{brand}</div>
              <div className={`ww-search ${styles.search}`} aria-hidden>
                <PhoneIcon name="search" size={18} />
                {copy.search}
                <span>{walletCopy.identity.domain}</span>
              </div>
              <div className={styles.tools} aria-hidden>
                <span>
                  <Icon name="moon" size={20} />
                </span>
                <span>
                  <PhoneIcon name="bell" size={20} />
                </span>
                <span>
                  <PhoneIcon name="qr-code" size={20} />
                </span>
              </div>
              <div className={styles.chip}>
                <GradientInitialAvatar name={owner} size={32} />
                <span>
                  <b>{owner}</b>
                  <small>{walletCopy.identity.domain}</small>
                </span>
              </div>
            </header>
            {children}
          </div>
        </main>
      </div>
    </ZkMoneyRoot>
  )
}
