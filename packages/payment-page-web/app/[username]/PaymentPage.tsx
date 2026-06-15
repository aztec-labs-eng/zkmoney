"use client"

import { useMemo, useState } from "react"
import type { WebProfile } from "../../lib/profile"

const QUICK_AMOUNTS = [10, 25, 50]

function currencySymbol(currency: string): string {
  const parts = new Intl.NumberFormat("en", { style: "currency", currency }).formatToParts(0)
  return parts.find((part) => part.type === "currency")?.value ?? currency
}

export function PaymentPage({ profile }: { profile: WebProfile }) {
  const [amount, setAmount] = useState("")
  const [note, setNote] = useState("")

  const symbol = useMemo(() => currencySymbol(profile.baseCurrency), [profile.baseCurrency])
  const initials = `${profile.firstName[0]}${profile.lastName[0]}`.toUpperCase()

  const onAmountChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.]/g, "")
    const [whole = "", ...rest] = cleaned.split(".")
    const next =
      rest.length > 0 ? `${whole.slice(0, 7)}.${rest.join("").slice(0, 2)}` : whole.slice(0, 7)
    setAmount(next)
  }

  return (
    <div className="page">
      <header className="header">
        <a className="header__wordmark" href="/">
          zk.money<span> Payment Page</span>
        </a>
      </header>
      <div className="page__column">
        <div className="card">
          <section className="profile">
            <div className="profile__avatar">{initials}</div>
            <div className="profile__identity">
              <h1 className="profile__name">
                {profile.firstName} {profile.lastName}
              </h1>
              <p className="profile__username">@{profile.username}</p>
            </div>
          </section>

          <section className="amount-hero">
            <div className={`amount-hero__row${amount ? "" : " amount-hero__row--empty"}`}>
              <span>{symbol}</span>
              <input
                className="amount-hero__input"
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0"
                aria-label="Amount"
                value={amount}
                onChange={(e) => onAmountChange(e.target.value)}
                style={{ width: `${Math.max(amount.length, 1)}ch` }}
              />
            </div>
          </section>

          <div className="amount-chips">
            {QUICK_AMOUNTS.map((value) => (
              <button
                key={value}
                className="amount-chip"
                type="button"
                onClick={() => setAmount(String(value))}
              >
                {symbol}
                {value}
              </button>
            ))}
          </div>

          <div className="field">
            <label className="field__label" htmlFor="note">
              Add note (optional)
            </label>
            <input
              id="note"
              className="note-input"
              type="text"
              placeholder="e.g. poker money"
              maxLength={140}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
        </div>
        <footer className="footer">
          <span>
            Powered by{" "}
            <a href="https://zk.money" target="_blank" rel="noreferrer">
              zk.money
            </a>
          </span>
        </footer>
      </div>
    </div>
  )
}
