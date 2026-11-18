import { Fragment, useRef, useState, type ReactNode } from "react"
import {
  ActivityListRow,
  GradientHeroCard,
  GradientInitialAvatar,
  Icon,
  PrimaryGradientButton,
  ZkMoneyRoot,
} from "@obsidion/web-ds"
import "../../../design-system/src/styles/styles.css"
import "../../../design-system/src/styles/cards-modals.css"
import { fmt } from "../lib/fmt"
import walletCopy from "../ui/AppShell/AppShell.copy"
import brandCopy from "../ui/brand/brand.copy"
import { BrandTile } from "../ui/brand/BrandTile/BrandTile"
import { PhoneIcon, type PhoneIconName } from "../ui/PhoneIcon"
import copy from "./DemoWallet.copy"
import styles from "./DemoWallet.module.css"

const owner = "@river-demo"
const recipient = "@mira-demo"
const startingBalance = 100
const amounts = [5, 10, 25] as const
const dollars = (n: number) => `$${n.toFixed(2)}`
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

export function DemoShell({ owner, children }: { owner: string; children: ReactNode }) {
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

export default function DemoWallet({ onExit }: { onExit: () => void }) {
  const [sent, setSent] = useState(0)
  const review = useRef<HTMLDialogElement>(null)
  const amount = useRef<HTMLSelectElement>(null)
  const exit = useRef<HTMLButtonElement>(null)

  function confirm() {
    const selected = amounts.find((value) => String(value) === amount.current?.value)
    if (sent || !selected || !review.current?.open) return
    review.current.close()
    setSent(selected)
    exit.current?.focus()
  }

  return (
    <DemoShell owner={owner}>
      <div>
        <div className={styles.banner}>
          <strong>{copy.banner}</strong>
          <button type="button" ref={exit} onClick={onExit}>
            {copy.exit}
          </button>
        </div>
        <section className="ww-activation">
          <div className="ww-activation__head">
            <div className="ww-activation__title">
              <h1 className="ww-activation__welcome">{fmt(copy.greeting, { tag: owner })}</h1>
            </div>
            <p className="ww-activation__lede">{copy.introduction}</p>
          </div>
          <div className={`ww-activation__hero ${styles.hero}`}>
            <GradientHeroCard
              avatar={<span className="ww-activation__eyebrow">{copy.balance}</span>}
              title={
                <span className={styles.balance} data-testid="practice-balance">
                  {dollars(startingBalance - sent)}
                </span>
              }
              footer={
                !sent && (
                  <button
                    className="ww-activation__cta zkm-btn-reset"
                    type="button"
                    data-testid="practice-send"
                    onClick={() => review.current?.showModal()}
                  >
                    {copy.send}
                    <Icon name="send" size={16} />
                  </button>
                )
              }
            />
          </div>
          <div role="status" className={styles.status}>
            {sent > 0 ? copy.complete : ""}
          </div>
          <section className={styles.feed}>
            <h2>{walletCopy.nav.activity}</h2>
            {sent > 0 && (
              <ActivityListRow
                counterparty={fmt(copy.sentTo, { tag: recipient })}
                timestamp={copy.when}
                amount={`−${dollars(sent)}`}
                avatarIcon="send"
              />
            )}
            <ActivityListRow
              counterparty={copy.start}
              timestamp={copy.funds}
              amount={`+${dollars(startingBalance)}`}
              avatarIcon="arrow-down"
            />
          </section>
        </section>
      </div>
      <dialog
        ref={review}
        className={styles.dialog}
        aria-labelledby="demo-review-title"
        aria-describedby="demo-review-description"
      >
        <span className={styles.flag}>{copy.flag}</span>
        <h2 id="demo-review-title">{copy.review}</h2>
        <p id="demo-review-description">{copy.disclaimer}</p>
        <div className={styles.contact}>
          <GradientInitialAvatar name={recipient} size={40} />
          <div>
            <strong>{recipient}</strong>
            <small>{copy.contact}</small>
          </div>
        </div>
        <label htmlFor="demo-amount">{copy.amount}</label>
        <select ref={amount} id="demo-amount">
          {amounts.map((value) => (
            <option key={value} value={value}>
              {dollars(value)}
            </option>
          ))}
        </select>
        <div className={styles.actions}>
          <PrimaryGradientButton title={copy.confirm} testId="practice-confirm" onClick={confirm} />
          <PrimaryGradientButton
            title={copy.cancel}
            testId="practice-cancel"
            buttonStyle="plain"
            onClick={() => review.current?.close()}
          />
        </div>
      </dialog>
    </DemoShell>
  )
}
