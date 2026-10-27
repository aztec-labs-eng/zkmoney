import { useState } from "react"
import { Navigate, useNavigate } from "react-router-dom"
import { GradientText, PrimaryGradientButton } from "@obsidion/web-ds"
import { usdAtomicFloor as dollars } from "../../ui/format"
import { LimitsRow } from "../deposit/DepositAddressSheet"
import { DepositScreen } from "../deposit/DepositScreen"
import { GoldWithdrawSheet } from "./GoldWithdrawSheet"
import { ounces } from "./GoldRow"
import { useGold } from "./useGold"
import "./gold.css"

/** `3 hours ago`: how old the feed's answer is. */
export function priceAge(updatedAt: bigint, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now / 1000 - Number(updatedAt)) / 60))
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} days ago`
}

/**
 * Gold: the private gold balance in troy ounces and its USD value at the gold feature's price, a deposit of the gold
 * token to a fresh address, and a withdrawal of it to an Ethereum address. Shown only where the deployment has Gold.
 */
export function GoldScreen() {
  const gold = useGold()
  const navigate = useNavigate()
  const [sheet, setSheet] = useState<"deposit" | "withdraw">()
  if (gold.available === false) return <Navigate to="/" replace />
  const token = gold.token
  return (
    <div className="ww-panel ww-gold" data-testid="gold-screen">
      <GradientText size={24} weight={700}>
        Gold
      </GradientText>
      <div className="ww-gold__balance">
        <span className="ww-gold__ounces" data-testid="gold-balance">
          {token && gold.balance !== undefined ? ounces(gold, gold.balance) : "…"}
        </span>
        <span className="ww-gold__value" data-testid="gold-value">
          {gold.value !== undefined
            ? dollars(gold.value)
            : gold.price === null
            ? "Value unavailable"
            : "…"}
        </span>
      </div>
      {token && (
        <p className="ww-gold__fine">
          Held privately as {token.symbol}. One {token.symbol} is one troy ounce of gold.
        </p>
      )}
      <div className="ww-gold__rows">
        <LimitsRow
          label="Price of 1 oz"
          value={
            gold.price
              ? dollars(gold.price.usdPerToken)
              : gold.price === null
              ? "Unavailable"
              : "Checking…"
          }
          testId="gold-price"
        />
        {gold.price && <LimitsRow label="Price updated" value={priceAge(gold.price.updatedAt)} />}
      </div>
      {gold.price === null && (
        <p className="ww-gold__fine" role="status">
          The gold price can't be read right now. Your gold is safe, and withdrawals wait until the
          price is back.
        </p>
      )}
      <div className="ww-gold__actions">
        <PrimaryGradientButton
          title="Deposit gold"
          isDisabled={!token}
          onClick={() => setSheet("deposit")}
          testId="gold-deposit"
        />
        <PrimaryGradientButton
          title="Withdraw"
          buttonStyle="dark"
          isDisabled={!token || !gold.balance}
          onClick={() => setSheet("withdraw")}
          testId="gold-withdraw"
        />
      </div>
      <button type="button" className="zkm-btn-reset ww-gold__link" onClick={() => navigate("/")}>
        Back to Home
      </button>
      {sheet === "deposit" && token && (
        <DepositScreen
          onClose={() => setSheet(undefined)}
          only={{ token: token.address, title: "Deposit gold" }}
        />
      )}
      {sheet === "withdraw" && token && (
        <GoldWithdrawSheet gold={gold} onClose={() => setSheet(undefined)} />
      )}
    </div>
  )
}
