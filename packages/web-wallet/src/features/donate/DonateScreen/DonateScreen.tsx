/**
 * A donate page on a link, for a visitor or an account: the total raised, the amount and its cost,
 * the terms, then a visitor's log-in choice, or an account's confirm sheet, its donation as a
 * sponsored withdrawal to the link's Ethereum address, and the link to share once it is sent.
 */
import { useNavigate, useSearchParams } from "react-router-dom"
import { useScreener, useStore } from "@obsidion/front-core/react"
import type { DonationLink } from "@obsidion/sdk"
import { Icon, PrimaryGradientButton, TextField } from "@obsidion/web-ds"
import {
  DONATION_PRESETS,
  dollarsAtomic,
  wholeDollars,
} from "@obsidion/wallet-features/donate/donationAmounts"
import { donateFlowDeps, openDonateFlow } from "@obsidion/wallet-features/flows/donate/donateFlow"
import { shortDonationUrl } from "@obsidion/wallet-features/flows/shortLinks"
import {
  donateBlock,
  donateStart,
  selectDonationTerms,
  type DonateLimits,
  type DonateState,
} from "@obsidion/wallet-features/flows/donate/donateTransition"
import type { WithdrawStage } from "@obsidion/wallet-features/flows/withdraw/withdrawGateway"
import { usdWhole } from "@obsidion/wallet-features/format"
import { donationCardOrigin } from "../../../config/features"
import { fmt, fmtNodes } from "../../../lib/fmt"
import { useSession } from "../../../session/session"
import { BrandLockup } from "../../../ui/BrandLockup"
import { shortAddr, usdAtomic } from "../../../ui/format"
import { useLinkSharing } from "../../../ui/hooks"
import { Modal } from "../../../ui/Modal"
import { useScreenFlow } from "../../../ui/useScreenFlow"
import { useTxAmountCap } from "../../token/useTxAmountCap"
import copy from "./DonateScreen.copy"
import styles from "./DonateScreen.module.css"

const STAGE_PROGRESS: Record<WithdrawStage, number> = {
  building: 0.2,
  proving: 0.6,
  submitting: 0.9,
}

const chip = (selected: boolean) =>
  `zkm-btn-reset zkm-amount-chip zkm-pressable zkm-amount-chip--flat ${
    selected ? "zkm-amount-chip--selected" : ""
  }`

export function DonateScreen({
  link,
  seed,
  decimals,
  start,
  visitor,
}: {
  link: DonationLink
  seed: Uint8Array
  decimals: number
  /** The state it opens on, for the dev mocks. */
  start?: Partial<DonateState>
  /** A visitor's page; each takes the whole dollars chosen. */
  visitor?: { onLogIn: (dollars: bigint) => void; onCreate: (dollars: bigint) => void }
}) {
  const session = useSession()
  const navigate = useNavigate()
  const [search] = useSearchParams()
  const screener = useScreener()
  const { title } = link
  const sharing = useLinkSharing(
    shortDonationUrl(donationCardOrigin, seed),
    fmt(copy.donateTo, { title }),
  )
  const total = useStore(session.page.donationTotal(link.recipient))
  const terms = selectDonationTerms(
    useStore(session.page.activeExecutorTerms),
    useTxAmountCap(),
    decimals,
  )
  const balance = useStore(session.balances.view)
  const spendable = balance.main?.atomic ?? 0n
  const limits: DonateLimits = {
    terms: !!link.terms,
    maxAtomic: terms.maxAtomic,
    account: visitor
      ? undefined
      : {
          feeAtomic: terms.feeAtomic,
          balanceAtomic: balance.readThisSession ? spendable : undefined,
        },
  }
  const flow = useScreenFlow({ link, limits, screener }, (latest) => {
    const initial = donateStart(wholeDollars(search.get("amount")), decimals, start)
    return openDonateFlow(donateFlowDeps(session, initial, decimals), latest)
  })
  const s = useStore(flow.state)
  const block = donateBlock(s, limits)
  const { choice, donated } = s
  const { atomic } = choice
  const chosen = atomic === undefined ? undefined : usdWhole(atomic, decimals)
  const max = terms.maxAtomic === undefined ? undefined : usdWhole(terms.maxAtomic, decimals)
  const { feeAtomic } = terms
  const fee =
    feeAtomic === undefined
      ? undefined
      : feeAtomic === 0n
      ? copy.free
      : usdAtomic(feeAtomic, decimals)
  const sum =
    feeAtomic === undefined || atomic === undefined
      ? undefined
      : usdAtomic(atomic + feeAtomic, decimals)
  const dollars = atomic === undefined ? undefined : atomic / 10n ** BigInt(decimals)
  const sending = s.stage && !s.confirming ? s.stage : undefined
  const count = total.status === "ready" ? total.value.count : undefined
  const sheetTitle = visitor ? copy.choose : fmt(copy.confirmTitle, { amount: chosen ?? "", title })
  const confirmRows: [string, string, string?][] = [
    [copy.to, title, shortAddr(link.recipient)],
    [copy.arrivesOn, copy.ethereum],
    [copy.fee, fee ?? copy.checking],
    [copy.total, sum ?? copy.checking],
    [fmt(copy.confirmSees, { title }), copy.seesValue, copy.seesNot],
  ]

  const form = (
    <>
      <section className={styles.hero}>
        <span className={styles.badge}>
          <Icon name="shield-check" size={36} />
        </span>
        <span className={styles.heroTitle}>{fmt(copy.donateTo, { title })}</span>
        {total.status === "failed" ? (
          <span className={styles.heroSub}>{copy.totalUnavailable}</span>
        ) : (
          <>
            <span className={styles.total} data-loading={total.status !== "ready" || undefined}>
              {total.status === "ready" ? usdWhole(total.value.total, decimals) : copy.zero}
            </span>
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
                onClick={() => flow.preset(presetAtomic)}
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
            onChange={flow.other}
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
      {atomic !== undefined && (
        <dl className={styles.cost} data-testid="donate-cost">
          <div className={styles.row}>
            <dt>{copy.fee}</dt>
            <dd>{fee ?? copy.checking}</dd>
          </div>
          <div className={styles.row}>
            <dt>{copy.total}</dt>
            <dd className={styles.costTotal}>{sum ?? copy.checking}</dd>
          </div>
        </dl>
      )}
      {block === "short" && chosen && (
        <p className={styles.note}>
          {fmt(copy.short, { balance: usdAtomic(spendable, decimals), amount: chosen })}
        </p>
      )}
      {link.terms && (
        <label className={`ww-deposit-warning__again ${styles.accept}`} data-testid="donate-terms">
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
      {block === "short" ? (
        <PrimaryGradientButton title={copy.addMoney} onClick={() => navigate("/deposit")} />
      ) : (
        <PrimaryGradientButton
          title={
            s.failure
              ? copy.retry
              : chosen === undefined
              ? copy.donate
              : fmt(copy.donateAmount, { amount: chosen })
          }
          isDisabled={block !== undefined}
          isLoading={!visitor && !balance.readThisSession}
          onClick={flow.confirm}
        />
      )}
      <p className={styles.sees}>
        <Icon name="lock" size={12} />
        {fmt(copy.sees, { title })}
      </p>
    </>
  )

  return (
    <div className={styles.page}>
      <div
        className={styles.column}
        data-testid={
          donated !== undefined ? "donate-done" : sending ? "donate-sending" : "donate-page"
        }
      >
        <header className={styles.top}>
          <BrandLockup />
          {!visitor && !sending && donated === undefined && balance.known && (
            <span className={styles.balance}>{usdAtomic(spendable, decimals)}</span>
          )}
        </header>
        {donated !== undefined ? (
          <>
            <section className={styles.status}>
              <span className={styles.check}>
                <Icon name="checkmark" size={40} />
              </span>
              <h1 className={styles.doneTitle}>
                {fmt(copy.doneTitle, { amount: usdWhole(donated, decimals), title })}
              </h1>
              <p className={styles.body}>{fmt(copy.doneBody, { title })}</p>
            </section>
            <div className={styles.spacer} />
            <div className={styles.receipt}>
              <span className={styles.badgeSmall}>
                <Icon name="shield-check" size={22} />
              </span>
              <span className={styles.receiptText}>
                <strong>{fmt(copy.row, { title })}</strong>
                <small>{copy.rowWhen}</small>
              </span>
              <span className={styles.receiptAmount}>
                {fmt(copy.spent, { amount: usdAtomic(donated, decimals) })}
              </span>
            </div>
            <div className={styles.pair}>
              <PrimaryGradientButton
                title={copy.close}
                buttonStyle="secondary"
                onClick={() => navigate("/")}
              />
              <PrimaryGradientButton
                title={sharing.copied ? copy.copied : copy.share}
                onClick={() => void sharing.share()}
              />
            </div>
          </>
        ) : sending ? (
          <>
            <section className={styles.status}>
              <span className={styles.badge}>
                <Icon name="shield-check" size={36} />
              </span>
              <span className={styles.heroTitle}>{fmt(copy.donating, { title })}</span>
              {chosen !== undefined && <span className={styles.total}>{chosen}</span>}
              <p className={styles.body}>{copy.donatingBody}</p>
            </section>
            <div className={styles.progressCard}>
              <div
                className={styles.track}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(STAGE_PROGRESS[sending] * 100)}
              >
                <span style={{ width: `${STAGE_PROGRESS[sending] * 100}%` }} />
              </div>
              <p>{copy.keepOpen}</p>
            </div>
          </>
        ) : (
          form
        )}
      </div>
      {s.confirming && chosen !== undefined && dollars !== undefined && (
        <Modal variant="bare" label={sheetTitle} onClose={s.stage ? undefined : flow.close}>
          {visitor ? (
            <div className={styles.sheet}>
              <h2 className={styles.sheetTitle}>{sheetTitle}</h2>
              <div className={styles.actions}>
                <PrimaryGradientButton
                  title={copy.logIn}
                  onClick={() => visitor.onLogIn(dollars)}
                />
                <PrimaryGradientButton
                  title={copy.create}
                  buttonStyle="dark"
                  onClick={() => visitor.onCreate(dollars)}
                />
              </div>
            </div>
          ) : (
            <div className={styles.sheet} data-testid="donate-confirm">
              <div className={styles.sheetHead}>
                <span className={styles.badgeSmall}>
                  <Icon name="shield-check" size={26} />
                </span>
                <h2 className={styles.sheetTitle}>{sheetTitle}</h2>
              </div>
              <dl className={styles.rows}>
                {confirmRows.map(([label, value, sub]) => (
                  <div key={label} className={styles.confirmRow}>
                    <dt>{label}</dt>
                    <dd>
                      <span>{value}</span>
                      {sub && <small>{sub}</small>}
                    </dd>
                  </div>
                ))}
              </dl>
              <div className={styles.pair}>
                <PrimaryGradientButton
                  title={copy.cancel}
                  buttonStyle="secondary"
                  isDisabled={!!s.stage}
                  onClick={flow.close}
                />
                <PrimaryGradientButton
                  title={copy.donate}
                  isLoading={!!s.stage}
                  isDisabled={fee === undefined || !!s.stage}
                  onClick={() => void flow.submit()}
                />
              </div>
              <p className={styles.passkey}>{copy.passkey}</p>
              {link.terms && (
                <a
                  className={styles.terms}
                  href={link.terms}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {copy.terms}
                </a>
              )}
            </div>
          )}
        </Modal>
      )}
    </div>
  )
}
