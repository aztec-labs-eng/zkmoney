/**
 * A donate page on a link, for a visitor or an account: the total raised, the amount, the terms,
 * then a visitor's log-in choice, or an account's Withdraw flow to the link's Ethereum address.
 */
import { useState } from "react"
import { useSearchParams } from "react-router-dom"
import { useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import {
  IN_APP_UP_FRONT_COPY,
  currentIsXInAppBrowser,
  type InAppUpFront,
} from "@obsidion/passkey-web"
import { Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import {
  DONATION_PRESETS,
  dollarsAtomic,
  wholeDollars,
} from "@obsidion/wallet-features/donate/donationAmounts"
import { donationWithdraw, openDonateFlow } from "@obsidion/wallet-features/flows/donate/donateFlow"
import {
  donateBlock,
  donateStart,
  selectDonationMax,
  type DonateLimits,
} from "@obsidion/wallet-features/flows/donate/donateTransition"
import type { BridgeOutChain } from "@obsidion/wallet-features/flows/withdraw/bridgeOutQuote"
import { usdWhole } from "@obsidion/wallet-features/format"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { BrandLockup } from "../../parts/BrandLockup"
import { Modal } from "../../parts/Modal"
import { useScreenFlow } from "../../parts/useScreenFlow"
import { useTxAmountCap } from "@obsidion/wallet-features/flows/token/useTxAmountCap"
import { OpenInBrowser } from "../../identity/OpenInBrowser/OpenInBrowser"
import { WithdrawFlow } from "../../withdraw/WithdrawFlow/WithdrawFlow"
import copy from "@obsidion/wallet-features/donate/DonateScreen/DonateScreen.copy"
import styles from "./DonateScreen.module.css"

/** A donation lands on Ethereum: the Withdraw flow offers no bridge. */
const NO_ROUTES: readonly BridgeOutChain[] = []

const chip = (selected: boolean) =>
  `zkm-btn-reset zkm-amount-chip zkm-pressable zkm-amount-chip--flat ${
    selected ? "zkm-amount-chip--selected" : ""
  }`

export function DonateScreen({
  link,
  decimals,
  visitor,
}: {
  link: DonationLink
  decimals: number
  /**
   * A visitor's page; each takes the whole dollars chosen. In an app's built-in browser, where a
   * passkey cannot run, `inApp` swaps the log-in choice for a way out to the phone's browser.
   */
  visitor?: {
    onLogIn: (dollars: bigint) => void
    onCreate: (dollars: bigint) => void
    inApp?: InAppUpFront
  }
}) {
  const session = useSession()
  const { page } = session
  const [search, setSearch] = useSearchParams()
  // X's own browser can't run a passkey or hand the page to a real one, so its ⋮ menu is the way out,
  // and the address carries the chosen amount there.
  const inX = !!visitor?.inApp && currentIsXInAppBrowser()
  const [leaving, setLeaving] = useState(false)
  const keepAmount = (dollars: bigint | undefined) => {
    if (!inX) return
    const query = new URLSearchParams(search)
    if (dollars) query.set("amount", String(dollars))
    else query.delete("amount")
    setSearch(query, { replace: true })
  }
  const { title } = link
  const total = useStore(page.donationTotal(link.recipient))
  const maxAtomic = selectDonationMax(
    useStore(page.activeExecutorTerms),
    useTxAmountCap(session),
    decimals,
  )
  const limits: DonateLimits = { terms: !!link.terms, maxAtomic }
  const flow = useScreenFlow(limits, (latest) =>
    openDonateFlow(donateStart(wholeDollars(search.get("amount")), decimals), decimals, latest),
  )
  const s = useStore(flow.state)
  const block = donateBlock(s, limits)
  const { choice } = s
  const { atomic } = choice
  const chosen = atomic === undefined ? undefined : usdWhole(atomic, decimals)
  const max = maxAtomic === undefined ? undefined : usdWhole(maxAtomic, decimals)
  const dollars = atomic === undefined ? undefined : atomic / 10n ** BigInt(decimals)
  const count = total.status === "ready" ? total.value.count : undefined
  const withdraw =
    s.confirming && !visitor && atomic !== undefined
      ? donationWithdraw(link, atomic, decimals, page.config.l1ChainId)
      : undefined

  return (
    <div className={styles.page}>
      <div className={styles.column} data-testid="donate-page">
        <header className={styles.top}>
          <BrandLockup />
        </header>
        <section className={styles.hero}>
          <span className={styles.badge}>
            <Icon name="shield-check" size={36} />
          </span>
          <span className={styles.heroTitle}>{fmt(copy.donateTo, { title })}</span>
          {link.verified ? (
            <span className={styles.verified}>{copy.verified}</span>
          ) : (
            <span className={styles.unverified} data-testid="donate-unverified">
              {copy.unverified}
              <span className={styles.address}>{link.recipient}</span>
            </span>
          )}
          {total.status === "failed" ? (
            <span className={styles.heroSub}>{copy.totalUnavailable}</span>
          ) : (
            <>
              {total.status === "ready" ? (
                <span className={styles.total}>{usdWhole(total.value.total, decimals)}</span>
              ) : (
                <span className={styles.totalLoading} aria-hidden="true" />
              )}
              <span className={styles.heroSub}>{copy.raised}</span>
              {count !== undefined && count > 0 && (
                <span className={styles.count}>
                  {count === 1
                    ? copy.count.one
                    : fmt(copy.count.many, { count: count.toLocaleString("en-US") })}
                </span>
              )}
            </>
          )}
        </section>
        <div className={styles.amounts}>
          <div className="zkm-amount-chips" role="group" aria-label={copy.otherLabel}>
            {DONATION_PRESETS.map((preset) => {
              const presetAtomic = dollarsAtomic(preset, decimals)
              const selected = choice.kind === "preset" && atomic === presetAtomic
              return (
                <button
                  key={String(preset)}
                  type="button"
                  className={chip(selected)}
                  aria-pressed={selected}
                  onClick={() => {
                    flow.preset(presetAtomic)
                    keepAmount(preset)
                  }}
                >
                  {usdWhole(presetAtomic, decimals)}
                </button>
              )
            })}
            <button
              type="button"
              className={chip(choice.kind === "other")}
              aria-pressed={choice.kind === "other"}
              onClick={() => choice.kind !== "other" && flow.other("")}
            >
              {copy.other}
            </button>
          </div>
          {choice.kind === "other" && (
            <TextField
              label={copy.otherLabel}
              value={choice.text}
              onChange={(text) => {
                flow.other(text)
                const typed = flow.state.get().choice.atomic
                keepAmount(typed === undefined ? undefined : typed / 10n ** BigInt(decimals))
              }}
              placeholder={copy.otherPlaceholder}
              inputMode="numeric"
              autoFocus
              error={block === "over" && max ? fmt(copy.otherOver, { max }) : undefined}
              trailing={
                max ? (
                  <span className={styles.helper}>{fmt(copy.otherHelper, { max })}</span>
                ) : undefined
              }
            />
          )}
        </div>
        {link.terms && !inX && (
          <label
            className={`ww-deposit-warning__again ${styles.accept}`}
            data-testid="donate-terms"
          >
            <input
              type="checkbox"
              checked={s.accepted}
              onChange={(e) => flow.accept(e.target.checked)}
            />
            <span>
              {fmtNodes(copy.accept, {
                terms: (
                  <a href={link.terms} target="_blank" rel="noopener noreferrer">
                    {copy.terms}
                  </a>
                ),
              })}
            </span>
          </label>
        )}
        {leaving ? (
          <p className={styles.leaveX} data-testid="donate-x-hint">
            <span>{copy.openInBrowser}</span>
          </p>
        ) : (
          <PrimaryGradientButton
            title={chosen === undefined ? copy.donate : fmt(copy.donateAmount, { amount: chosen })}
            isDisabled={inX ? block !== undefined && block !== "terms" : block !== undefined}
            onClick={inX ? () => setLeaving(true) : flow.confirm}
          />
        )}
      </div>
      {leaving && (
        <span className={styles.pointer} aria-hidden="true" data-testid="donate-x-menu-pointer">
          <Icon name="arrow-down" size={32} />
        </span>
      )}
      {s.confirming && visitor && dollars !== undefined && (
        <Modal variant="bare" label={copy.choose} onClose={flow.close}>
          {visitor.inApp ? (
            <div className={styles.sheet} data-testid="donate-in-app">
              <h2 className={styles.sheetTitle}>{IN_APP_UP_FRONT_COPY.title}</h2>
              <p className="ww-paylink-summary__caption">{IN_APP_UP_FRONT_COPY.line}</p>
              <OpenInBrowser
                path={`/d?${new URLSearchParams({
                  ...Object.fromEntries(search),
                  amount: String(dollars),
                })}`}
                mode={visitor.inApp}
              />
            </div>
          ) : (
            <div className={styles.sheet}>
              <h2 className={styles.sheetTitle}>{copy.choose}</h2>
              <div className={styles.actions}>
                <PrimaryGradientButton
                  title={copy.logIn}
                  onClick={() => visitor.onLogIn(dollars)}
                />
                <PrimaryGradientButton
                  title={copy.create}
                  buttonStyle="secondary"
                  onClick={() => visitor.onCreate(dollars)}
                />
              </div>
            </div>
          )}
        </Modal>
      )}
      {withdraw && (
        <WithdrawFlow
          entry={withdraw.entry}
          routes={NO_ROUTES}
          l1ChainId={page.config.l1ChainId}
          start={withdraw}
          onClose={flow.close}
        />
      )}
    </div>
  )
}
