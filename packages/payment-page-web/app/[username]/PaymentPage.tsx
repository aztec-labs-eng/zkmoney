"use client"

import { useMemo, useState } from "react"
import type { WebProfile } from "../../lib/profile"

const CURRENCIES = ["USD"]

function currencySymbol(currency: string): string {
  const parts = new Intl.NumberFormat("en", { style: "currency", currency }).formatToParts(0)
  return parts.find((part) => part.type === "currency")?.value ?? currency
}

function AppleLogo() {
  return (
    <svg width="14" height="17" viewBox="0 0 814 1000" fill="currentColor" aria-hidden="true">
      <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
    </svg>
  )
}

export function PaymentPage({ profile }: { profile: WebProfile }) {
  const [amount, setAmount] = useState("")
  const [currency, setCurrency] = useState(profile.baseCurrency)
  const [note, setNote] = useState("")
  const [noteOpen, setNoteOpen] = useState(false)

  const symbol = useMemo(() => currencySymbol(currency), [currency])
  const payable = Number.parseFloat(amount || "0") > 0
  const initials = `${profile.firstName[0]}${profile.lastName[0]}`.toUpperCase()

  const onAmountChange = (raw: string) => {
    const cleaned = raw.replace(/[^0-9.]/g, "")
    const [whole = "", ...rest] = cleaned.split(".")
    const next =
      rest.length > 0 ? `${whole.slice(0, 7)}.${rest.join("").slice(0, 2)}` : whole.slice(0, 7)
    setAmount(next)
  }

  const onPay = (method: string) => {
    // Payment rails not wired yet — scaffold only.
    console.log("pay", { method, amount, currency, note, to: profile.username })
  }

  return (
    <div className="page">
      <header className="header">
        <a className="header__wordmark" href="/">
          zk.money<span> Payment Page</span>
        </a>
      </header>
      <div className="page__column">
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

          <button className="currency-chip" type="button">
            {currency} <span className="currency-chip__caret">▼</span>
            <select
              className="currency-chip__select"
              aria-label="Currency"
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </button>

          {noteOpen ? (
            <input
              className="note-input"
              type="text"
              placeholder="Add a note"
              maxLength={140}
              autoFocus
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          ) : (
            <button className="note-button" type="button" onClick={() => setNoteOpen(true)}>
              + Add a note
            </button>
          )}
        </section>
        <footer className="footer">
          <span>Powered by <a href="https://zk.money" target="_blank" rel="noreferrer">
          zk.money
          </a></span>
        </footer>
      </div>
    </div>
  )
}
