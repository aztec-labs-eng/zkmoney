/**
 * The pot's sub-screens, the same for every pot: add money, the proposal list, the pay, payout and
 * refund composers, and one proposal to approve. The screen owns the data and the signing; these
 * render it and hand back proposals.
 */
import { useEffect, useState, type ReactNode } from "react"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  estimatePotBatch,
  newPotProposal,
  POT_MEMO_MAX_BYTES,
  potProposalProblem,
  POT_TX_AMOUNT_CAP,
  type PaylinkParams,
  type PotOutLeg,
  type PotProposal,
} from "@obsidion/sdk"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  dollars,
  normalizeGroupTag,
  resolveAssetConstants,
  SavingsFeeError,
  settleTabInPayout,
  type MemberNet,
  type TabPayout,
} from "@obsidion/front-core"
import {
  Card,
  GradientInitialAvatar,
  GradientToggle,
  Icon,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  TextField,
} from "@obsidion/web-ds"
import { getConfig } from "../../config/env"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow"
import { useBroadcastStatus } from "../broadcasts/useBroadcastStatus"
import { verifyTag } from "../contacts/registryResolution"
import { potTitle, ProgressBar } from "../group/groupPot"
import { HeroAmountInput, parseAtomic } from "./NewPotForm"
import {
  centShares,
  defaultPotDebits,
  defaultPotShares,
  describePotProposal,
  potShortfall,
  potSlotsTotal,
  potSlotsWithCredits,
  type PotFunds,
  type PotProposalGroup,
} from "./potProposals"

/** What every sub-screen reads. */
export interface PotView {
  params: PaylinkParams
  status: SplitLinkStatus
  meIdx: number
  memberCount: number
  who: (idx: number) => string
  /** The seed for a member's avatar: their tag where the roster carries one. */
  seed: (idx: number) => string
  whoAddress: (address: string) => string
  /** `$600` in a sentence. */
  fmt: (v: bigint) => string
  /** `$600.00` as a figure. */
  figure: (v: bigint) => string
  decimals: number
  funds: PotFunds
  /** The pot's goal, when it has one. */
  goal?: bigint
  /** What each member put in, counted on chain or not. */
  contributed: bigint[]
  /** What each member still has in the pot, counted on chain or not. */
  added: bigint[]
  /** A DAI pot's claimed deposits by address, per member: in no slot. */
  byAddress: bigint[]
  /** What no slot or deposit address accounts for, e.g. a plain transfer to the pot. */
  unattributed: bigint
  need: number
  creatorOnly: boolean
  /** Set for a pot started in a group. */
  groupTab?: PotGroupTab
  /** The pot holds sUSDS: its amounts are shares, which `fmt` shows at their DAI value. */
  saves: boolean
  /** Shares worth `dai`, and the DAI `shares` are worth; the identity for a DAI pot. */
  toShares: (dai: bigint) => bigint
  toDai: (shares: bigint) => bigint
  /** Formats a DAI amount, such as a fee. */
  fmtDai: (dai: bigint) => string
  /** A pot that saves: the interest its shares have earned, in DAI. */
  earned?: bigint
  /** A pot that saves: the burn that lands `dai` with whoever `to` names, and its fees. */
  buildPayment?: (to: PotPayee, dai: bigint) => Promise<{ out: PotOutLeg; fee: bigint }>
  /** A pot that saves: the fees on a payment of `dai`. Stable across renders. */
  paymentFee?: (dai: bigint) => Promise<bigint>
  busy?: string
}

/** Who a pot that saves pays: a roster slot, or anyone by their tag. */
export type PotPayee = { slot: number } | { recipient: AztecAddress; tag: string }

/** The group a pot was started in, as the group side supplies it. */
export interface PotGroupTab {
  name: string
  /** The tab and the round a payout would settle; absent while the tab cannot be read. */
  settle?: { nets: MemberNet[]; settles: { groupId: string; round: string } }
  /** Why a payout that settles the tab does not match this device's ledger, or null. */
  payoutProblem?: (p: PotProposal) => string | null
  onOpenGroup?: () => void
  /** Posts a line to the group's chat. */
  onComment?: (text: string) => Promise<void>
  /** Called once a payout has run. */
  onPayout?: (p: PotProposal, txHash: string) => void
}

const byteLength = (text: string) => new TextEncoder().encode(text).length
const sum = (values: bigint[]) => values.reduce((a, b) => a + b, 0n)

function clampMemo(text: string): string {
  let out = text
  while (byteLength(out) > POT_MEMO_MAX_BYTES) out = out.slice(0, -1)
  return out
}

/** The fee `feeFor` quotes for `atomic`, re-read as the amount settles. */
function useFee(
  feeFor: ((atomic: bigint) => Promise<bigint>) | undefined,
  atomic: bigint | undefined,
): { value?: bigint; error?: string } {
  const [state, setState] = useState<{ value?: bigint; error?: string }>({})
  useEffect(() => {
    setState({})
    if (!feeFor || atomic === undefined || atomic <= 0n) return
    let live = true
    const timer = setTimeout(() => {
      feeFor(atomic).then(
        (value) => live && setState({ value }),
        (e: unknown) =>
          live &&
          setState(
            e instanceof SavingsFeeError
              ? { value: e.fee }
              : { error: "Fees can't be read. Try again." },
          ),
      )
    }, 300)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [feeFor, atomic])
  return state
}

/** Why `p` cannot run in one sponsored tx, or null. */
function batchProblem(p: PotProposal, memberCount: number): string | null {
  const shape = potProposalProblem(p, memberCount)
  if (shape) return shape === "nothing to pay out" ? "Nothing to pay out yet." : "This can't run."
  const estimate = estimatePotBatch(p, {
    memberCount,
    sponsored: true,
    newRecipients: p.legs.length,
  })
  return estimate.fits ? null : "Too much for one transaction. Pay fewer people at once."
}

/** "Needs 1 more approval. It runs as soon as it has 2." */
export function approvalFooter(
  view: Pick<PotView, "need" | "creatorOnly" | "meIdx" | "who">,
): string {
  if (view.creatorOnly) {
    return view.meIdx === 0 ? "It runs as soon as you propose it." : `${view.who(0)} approves it.`
  }
  const more = view.need - 1
  if (more <= 0) return "It runs as soon as you propose it."
  return `Needs ${more} more approval${more === 1 ? "" : "s"}. It runs as soon as it has ${
    view.need
  }.`
}

export function Row({
  label,
  value,
  tone,
  plain,
}: {
  label: string
  value: string
  tone?: "green"
  /** Regular weight, for a value that is not a figure. */
  plain?: boolean
}) {
  return (
    <div className="ww-pot-row">
      <span className="ww-pot-row__who ww-pot-muted">{label}</span>
      <b
        className="ww-pot-row__amount"
        data-tone={tone}
        style={plain ? { fontWeight: 500 } : undefined}
      >
        {value}
      </b>
    </div>
  )
}

/** Text in a field with a Copy pill. */
export function CopyField({
  text,
  copied,
  mono,
  onCopy,
}: {
  text: string
  copied: boolean
  mono?: boolean
  onCopy: () => void
}) {
  return (
    <div className="zkm-field__box" style={{ paddingRight: 8, borderRadius: 14 }}>
      <span
        className={["zkm-field__input", mono ? "ww-pot-mono" : ""].filter(Boolean).join(" ")}
        style={{
          lineHeight: "48px",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          ...(mono
            ? { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 13 }
            : {}),
        }}
      >
        {text}
      </span>
      <button
        type="button"
        className="zkm-btn-reset zkm-pressable ww-pot-pill"
        data-primary
        style={{ height: 32 }}
        onClick={onCopy}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  )
}

/** A member next to an amount or a state, led by their avatar. */
export function MemberRow({
  seed,
  label,
  sub,
  colors,
  trailing,
}: {
  seed: string
  label: string
  sub?: string
  colors?: readonly [string, string]
  trailing: ReactNode
}) {
  return (
    <div className="ww-pot-row">
      <span className="ww-pot-row__lead">
        <GradientInitialAvatar name={seed} size={28} {...(colors ? { colors } : {})} />
        <span>
          <span className="ww-pot-row__who">{label}</span>
          {sub && <small>{sub}</small>}
        </span>
      </span>
      {trailing}
    </div>
  )
}

function Segmented<T extends string>({
  options,
  value,
  pill,
  onChange,
}: {
  options: { value: T; label: string }[]
  value: T
  /** One rounded row, for a short set of modes. */
  pill?: boolean
  onChange: (v: T) => void
}) {
  return (
    <div className={pill ? "ww-seg ww-seg--pill" : "ww-seg ww-seg--wrap"} role="group">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className="zkm-btn-reset ww-seg__option"
          data-selected={o.value === value || undefined}
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** Base units as the plain decimal a field holds: `46.5`. */
function plainAmount(atomic: bigint, decimals: number): string {
  const unit = 10n ** BigInt(decimals)
  const whole = atomic / unit
  const frac = (atomic % unit).toString().padStart(decimals, "0").replace(/0+$/, "")
  return frac ? `${whole}.${frac}` : whole.toString()
}

/** Whole DAI without trailing zeros: "2583", "0.5". */
const daiCount = plainAmount

// ── Add to the pot ──────────────────────────────────────────────────────────

const shortAddress = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`
const CARD_EDGE = { boxShadow: "inset 0 0 0 1px var(--border-hairline)" }

/** Ready once the address is announced; until then, where the announcement stands. */
function DepositStatus({ address, ready }: { address: string; ready: boolean }) {
  const status = useBroadcastStatus(address)
  if (ready || status?.kind === "published") {
    const { symbol } = resolveAssetConstants(getConfig().network).DAI
    return <span className="ww-pot-ready">Ready · {symbol} on Ethereum</span>
  }
  return <BroadcastStatusRow address={address} />
}

export function PotAddView({
  view,
  walletBalance,
  depositAddress,
  copied,
  onCopy,
  onAdd,
  feeFor,
  addressProblem,
  requoted,
}: {
  view: PotView
  walletBalance: string
  depositAddress?: { address: string; ready: boolean; minimum?: bigint }
  copied: boolean
  onCopy: (address: string) => void
  onAdd: (amount: string) => void
  /** A pot that saves: what adding `atomic` DAI costs in fees. */
  feeFor?: (atomic: bigint) => Promise<bigint>
  /** Why no address can be shown yet. */
  addressProblem?: string
  /** Fees rose between the review and the add, which sent nothing: the new fee, for this amount. */
  requoted?: { atomic: bigint; fee: bigint; message: string }
}) {
  const [amount, setAmount] = useState("")
  const atomic = parseAtomic(amount, view.decimals)
  const quoted = useFee(feeFor, atomic)
  const rose = requoted && requoted.atomic === atomic ? requoted : undefined
  const fee = rose ? { value: rose.fee } : quoted
  const overCap = view.saves && atomic !== undefined && atomic > POT_TX_AMOUNT_CAP
  const underMin = fee.value !== undefined && atomic !== undefined && atomic < fee.value * 10n
  const valid = atomic !== undefined && atomic > 0n && !overCap && !underMin && !fee.error
  const cent = 10n ** BigInt(Math.max(0, view.decimals - 2))
  const fairShare =
    view.goal && view.memberCount > 0
      ? (view.goal / BigInt(view.memberCount) / cent) * cent
      : undefined
  const chips = [
    ...[50, 200].map((v) => ({ label: dollars(v), value: String(v) })),
    ...(fairShare
      ? [
          {
            label: `Fair share ${view.fmtDai(fairShare)}`,
            value: plainAmount(fairShare, view.decimals),
          },
        ]
      : []),
  ]
  return (
    <div className="ww-pay__form" style={{ marginTop: 16, gap: 12 }}>
      <Card radius={20} padding={14} style={CARD_EDGE}>
        <b className="ww-pot-card-title">From your balance</b>
        <div className="ww-pot-hero ww-pot-hero--lg" style={{ padding: "8px 0 0" }}>
          <HeroAmountInput
            label="Amount"
            value={amount}
            decimals={view.decimals}
            onChange={setAmount}
          />
          <span className="ww-pot-hint">
            Available: {dollars(Number(walletBalance) || 0, { cents: true })}
            {fee.value !== undefined && ` · Fee about ${view.fmtDai(fee.value)}`}
          </span>
          <div className="zkm-amount-chips ww-pot-chips" style={{ marginTop: 6 }}>
            {chips.map((c) => (
              <button
                key={c.label}
                type="button"
                className="zkm-btn-reset zkm-amount-chip zkm-amount-chip--flat"
                data-on={c.value === amount || undefined}
                aria-pressed={c.value === amount}
                onClick={() => setAmount(c.value)}
              >
                {c.label}
              </button>
            ))}
          </div>
        </div>
        {overCap && (
          <span className="ww-pot-hint" data-tone="pink">{`Add at most ${daiCount(
            POT_TX_AMOUNT_CAP,
            view.decimals,
          )} DAI at a time.`}</span>
        )}
        {underMin && fee.value !== undefined && (
          <span className="ww-pot-hint" data-tone="pink">
            {`Add at least ${daiCount(fee.value * 10n, view.decimals)} DAI.`}
          </span>
        )}
        {fee.error && (
          <span className="ww-pot-hint" data-tone="pink">
            {fee.error}
          </span>
        )}
        {rose && (
          <span className="ww-pot-hint" data-tone="pink">
            {rose.message}
          </span>
        )}
        <div style={{ marginTop: 12 }}>
          <PrimaryGradientButton
            title={view.busy === "fund" ? "Adding…" : valid ? `Add ${view.fmtDai(atomic)}` : "Add"}
            isDisabled={!!view.busy || !valid}
            onClick={() => onAdd(amount)}
          />
        </div>
      </Card>
      <Card radius={20} padding={14} style={CARD_EDGE}>
        <b className="ww-pot-card-title">From an Ethereum wallet</b>
        <span
          className="ww-pot-hint"
          style={{ display: "block", margin: "6px 0 12px", fontSize: 13 }}
        >
          Your own address for this pot. Money sent here counts as yours.
          {view.saves &&
            depositAddress?.minimum !== undefined &&
            ` Send ${daiCount(depositAddress.minimum, view.decimals)} to ${daiCount(
              POT_TX_AMOUNT_CAP,
              view.decimals,
            )} DAI in one go. The next deposit gets a new address.`}
        </span>
        {depositAddress ? (
          <>
            <CopyField
              text={shortAddress(depositAddress.address)}
              mono
              copied={copied}
              onCopy={() => onCopy(depositAddress.address)}
            />
            <div style={{ marginTop: 10 }}>
              <DepositStatus address={depositAddress.address} ready={depositAddress.ready} />
            </div>
          </>
        ) : (
          <span className="ww-pot-hint" style={{ display: "block" }}>
            {addressProblem ?? "Getting your address…"}
          </span>
        )}
      </Card>
    </div>
  )
}

// ── Propose ─────────────────────────────────────────────────────────────────

export type PotComposer = "pay" | "close" | "refund"

export function PotProposeView({
  view,
  onPick,
}: {
  view: PotView
  onPick: (composer: PotComposer) => void
}) {
  const rule = view.creatorOnly
    ? view.meIdx === 0
      ? "Anything that moves the pot needs only you to approve."
      : `Anything that moves the pot needs ${view.who(0)} to approve.`
    : `Anything that moves the pot needs ${view.need} of ${view.memberCount} to approve, and you count as the first.`
  const option = (icon: string, label: string, description: string, pick: PotComposer) => (
    <div className="ww-pot-tile">
      <SettingsRow
        leading={
          <span className="ww-pot-tile__icon">
            <Icon name={icon} size={20} color="#fff" />
          </span>
        }
        label={label}
        labelSize={15}
        description={description}
        onClick={() => onPick(pick)}
        trailing={<RowChevron />}
      />
    </div>
  )
  return (
    <div className="ww-pay__form" style={{ marginTop: 8, gap: 12, flex: 1 }}>
      <span className="ww-pot-hint" style={{ fontSize: 14, marginBottom: 4 }}>
        {rule}
      </span>
      {option(
        "arrow-right-line",
        view.groupTab ? "Pay someone in the group" : "Pay someone",
        view.saves
          ? "Cover a booking or a bill. It comes out of savings."
          : "Cover a booking or a bill.",
        "pay",
      )}
      {option("download", "Pay out and close", "Split what is left between members.", "close")}
      {option("undo-line", "Refund everyone", "Each person gets back what they added.", "refund")}
      {view.groupTab && (
        <div className="ww-pay__summary" style={{ marginTop: "auto", borderRadius: 18 }}>
          <span className="ww-pot-hint" style={{ fontSize: 13 }}>
            Shared costs like dinner go on the group's tab. The pot settles the tab when it closes.
          </span>
        </div>
      )}
    </div>
  )
}

// ── Pay someone ─────────────────────────────────────────────────────────────

const ANYONE = -1

export function PotPayView({
  view,
  onPropose,
}: {
  view: PotView
  onPropose: (p: PotProposal) => void
}) {
  const [to, setTo] = useState<number>()
  const [other, setOther] = useState("")
  const [otherError, setOtherError] = useState<string>()
  const [amount, setAmount] = useState("")
  const [memo, setMemo] = useState("")
  const [building, setBuilding] = useState(false)
  const [buildError, setBuildError] = useState<string>()
  const atomic = parseAtomic(amount, view.decimals)
  const amountError =
    amount.trim() !== "" && atomic === undefined ? "Enter a valid amount" : undefined
  // A pot that saves pays the amount asked; the fees come out of the pot on top.
  const fee = useFee(view.paymentFee, atomic)
  const outShares =
    atomic === undefined ? undefined : view.toShares(atomic + (view.saves ? fee.value ?? 0n : 0n))

  const draft = (recipient: AztecAddress, out?: PotOutLeg): PotProposal | undefined => {
    if (!atomic || atomic <= 0n) return undefined
    const extra = memo.trim() ? { memo: memo.trim() } : {}
    if (!view.saves) {
      return newPotProposal("pay", view.memberCount, {
        legs: [{ to: recipient, amount: atomic }],
        debits: defaultPotDebits(potSlotsWithCredits(view.funds), atomic),
        ...extra,
      })
    }
    const shares = out?.amount ?? outShares ?? 0n
    return newPotProposal("pay", view.memberCount, {
      debits: defaultPotDebits(potSlotsWithCredits(view.funds), shares),
      ...(out ? { out } : {}),
      ...extra,
    })
  }
  // Checked against a member until another recipient resolves; the leg's cost is the same.
  const preview = draft(view.params.members![to !== undefined && to >= 0 ? to : 0]!)
  // Until the payee's escrow is built, a pot that saves checks the burn by its size alone.
  const sized =
    preview && view.saves && outShares !== undefined
      ? { ...preview, out: { amount: outShares } as PotOutLeg }
      : preview
  const problem =
    buildError ??
    fee.error ??
    (sized
      ? potShortfall(sized, view.funds, view.fmt) ??
        (view.saves ? null : batchProblem(sized, view.memberCount))
      : null)
  const after =
    outShares !== undefined
      ? view.funds.spendable - (view.saves ? outShares : atomic!)
      : view.funds.spendable

  const submit = async () => {
    setBuildError(undefined)
    let recipient: AztecAddress | undefined
    let tag: string | undefined
    if (to !== undefined && to >= 0) recipient = view.params.members![to]
    else {
      const text = other.trim()
      if (!view.saves && /^0x[0-9a-fA-F]{64}$/.test(text)) {
        recipient = AztecAddress.fromStringUnsafe(text)
      } else {
        tag = text.replace(/^@/, "")
        const found = await verifyTag(tag).catch(() => null)
        if (found?.l2Address) recipient = AztecAddress.fromStringUnsafe(found.l2Address)
      }
      if (!recipient) {
        setOtherError(
          view.saves ? "No one found with that tag" : "No one found with that tag or address",
        )
        return
      }
    }
    if (!view.saves || !view.buildPayment || !atomic) {
      const p = draft(recipient!)
      if (p) onPropose(p)
      return
    }
    setBuilding(true)
    try {
      const payee: PotPayee =
        to !== undefined && to >= 0 ? { slot: to } : { recipient: recipient!, tag: tag! }
      const { out } = await view.buildPayment(payee, atomic)
      const p = draft(recipient!, out)
      const shortfall = p ? potShortfall(p, view.funds, view.fmt) : null
      if (shortfall) setBuildError(shortfall)
      else if (p) onPropose(p)
    } catch (e) {
      setBuildError(e instanceof Error ? e.message : String(e))
    } finally {
      setBuilding(false)
    }
  }

  return (
    <div className="ww-pay__form ww-group-form" style={{ marginTop: 8, gap: 16, flex: 1 }}>
      <div>
        <div className="ww-pot-label">
          <span className="zkm-field__label">To</span>
        </div>
        {to !== undefined && to >= 0 ? (
          <div className="ww-pay__summary" style={{ padding: 12 }}>
            <MemberRow
              seed={view.seed(to)}
              label={view.who(to)}
              trailing={
                <button
                  type="button"
                  className="zkm-btn-reset zkm-pressable ww-pot-row__action"
                  style={{ color: "var(--text-secondary)", fontWeight: 500 }}
                  onClick={() => setTo(undefined)}
                >
                  Change
                </button>
              }
            />
          </div>
        ) : (
          <Segmented
            options={[
              ...view.params.members!.map((_, i) => ({ value: String(i), label: view.who(i) })),
              { value: String(ANYONE), label: "Someone else" },
            ]}
            value={to === undefined ? "" : String(to)}
            onChange={(v) => {
              setTo(Number(v))
              setBuildError(undefined)
            }}
          />
        )}
        {to === ANYONE && (
          <div style={{ marginTop: 8 }}>
            <TextField
              placeholder={view.saves ? "@tag" : "@tag or address"}
              value={other}
              onChange={(v: string) => {
                setOther(v)
                setOtherError(undefined)
              }}
              error={otherError}
            />
          </div>
        )}
      </div>
      <div className="ww-pot-hero ww-pot-hero--lg" style={{ padding: 0 }}>
        <HeroAmountInput
          label="Amount"
          value={amount}
          decimals={view.decimals}
          onChange={(v) => {
            setAmount(v)
            setBuildError(undefined)
          }}
        />
        <span className="ww-pot-hint" data-tone={amountError ? "pink" : undefined}>
          {amountError ?? `${view.fmt(view.funds.spendable)} in the pot`}
        </span>
      </div>
      <div className="ww-pay__summary ww-pot-summary--tight">
        <Row label="Comes out of" value={view.saves ? "Savings" : "The pot"} />
        <Row label="Pot after" value={view.figure(after > 0n ? after : 0n)} />
        <Row
          label="Fee"
          value={!view.saves ? "Covered" : fee.value !== undefined ? view.fmtDai(fee.value) : "…"}
        />
      </div>
      <TextField
        label="What for"
        placeholder="Booking flights"
        value={memo}
        onChange={(v: string) => setMemo(clampMemo(v))}
      />
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <div className="ww-pot-foot">
        <span className="ww-pot-hint" style={{ textAlign: "center" }}>
          {approvalFooter(view)}
        </span>
        <PrimaryGradientButton
          title={view.busy === "sign" || building ? "Proposing…" : "Propose and approve"}
          isDisabled={
            !!view.busy ||
            building ||
            !preview ||
            !!problem ||
            to === undefined ||
            (to === ANYONE && other.trim() === "")
          }
          onClick={() => void submit()}
        />
      </div>
    </div>
  )
}

// ── Pay out and close ───────────────────────────────────────────────────────

type CloseSplit = "added" | "equal" | "custom"

export function PotCloseView({
  view,
  onPropose,
}: {
  view: PotView
  onPropose: (p: PotProposal) => void
}) {
  const [split, setSplit] = useState<CloseSplit>("added")
  const [custom, setCustom] = useState<string[]>([])
  const tab = view.groupTab?.settle
  const tags = view.params.memberTags ?? []
  const [settle, setSettle] = useState(!!tab)
  const payable = view.funds.spendable - view.funds.pending
  // A pot that saves pays out shares; the custom fields hold DAI.
  const asText = (shares: bigint) => plainAmount(view.toDai(shares), view.decimals)
  const parsed =
    split === "custom"
      ? absorbRounding(
          custom.map((t) => {
            const dai = parseAtomic(t || "0", view.decimals)
            return dai === undefined ? -1n : view.toShares(dai)
          }),
          payable,
        )
      : centShares(defaultPotShares(split, view.added, payable), view.decimals)
  const valid = parsed.every((v) => v >= 0n)
  const netted = valid && settle && tab ? settleTabInPayout(parsed, tags, tab.nets) : undefined
  const shares = netted?.ok ? netted.shares : parsed
  const assigned = valid ? parsed.reduce((a, b) => a + b, 0n) : undefined
  const netOf = (i: number) =>
    tab?.nets.find((n) => normalizeGroupTag(n.tag) === normalizeGroupTag(tags[i] ?? ""))?.net ?? 0n
  const tabProblem = netted && !netted.ok ? tabRefusal(netted, tags, view) : null

  const proposal: PotProposal | undefined =
    valid && !tabProblem
      ? newPotProposal("close", view.memberCount, {
          shares,
          ...countedCredits(view.funds),
          approvedActions: view.funds.actions,
          ...(settle && tab ? { settles: tab.settles } : {}),
        })
      : undefined
  const problem =
    tabProblem ??
    (proposal
      ? potShortfall(proposal, view.funds, view.fmt) ?? batchProblem(proposal, view.memberCount)
      : "Enter a valid amount for everyone")

  return (
    <div className="ww-pay__form" style={{ marginTop: 6, gap: 12, flex: 1 }}>
      <div
        className="ww-pot-hero ww-group-hero"
        style={{ padding: 0, gap: 4, lineHeight: "normal" }}
      >
        <span className="ww-pot-hero__label">{potLabel(view)}</span>
        <span className="ww-pot-hero__amount" style={{ fontSize: 40 }}>
          {view.figure(payable > 0n ? payable : 0n)}
        </span>
        {!!view.earned && (
          <span className="ww-pot-hero__sub">
            Includes +{view.fmtDai(view.earned)} interest, split the same way
          </span>
        )}
      </div>
      <Segmented<CloseSplit>
        pill
        options={[
          { value: "added", label: "As added" },
          { value: "equal", label: "Equal" },
          { value: "custom", label: "Custom" },
        ]}
        value={split}
        onChange={(v) => {
          // Custom opens on the amounts on screen, so nothing starts blank.
          if (v === "custom" && split !== "custom") {
            setCustom(parsed.map(asText))
          }
          setSplit(v)
        }}
      />
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {view.params.members!.map((_, i) => {
          const net = settle ? netOf(i) : 0n
          return (
            <div key={i} className="ww-pot-tile">
              <MemberRow
                seed={view.seed(i)}
                label={view.who(i)}
                sub={`Added ${view.fmt(view.contributed[i] ?? 0n)}${
                  net !== 0n ? ` · ${netLabel(net, view.fmt)}` : ""
                }`}
                trailing={
                  split === "custom" ? (
                    <span className="ww-pot-row__field">
                      <TextField
                        placeholder="0.00"
                        inputMode="decimal"
                        value={custom[i] ?? ""}
                        onChange={(v: string) =>
                          setCustom((prev) => prev.map((p, j) => (j === i ? v : p)))
                        }
                      />
                    </span>
                  ) : (
                    <span className="ww-pot-row__amount">{view.figure(shares[i] ?? 0n)}</span>
                  )
                }
              />
            </div>
          )
        })}
      </div>
      {split === "custom" && assigned !== undefined && (
        <span className="ww-pot-hint">
          {view.figure(assigned)} of {view.figure(payable)} assigned
        </span>
      )}
      {tab && (
        <div className="ww-pot-row">
          <span className="ww-pot-row__who ww-pot-muted">
            Settle the group's tab in this payout
          </span>
          <GradientToggle
            isOn={settle}
            onChange={setSettle}
            ariaLabel="Settle the group's tab in this payout"
          />
        </div>
      )}
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <div className="ww-pot-foot">
        <span className="ww-pot-hint" style={{ textAlign: "center" }}>
          The pot closes after this.{settle && tab ? " The tab shows everyone settled." : ""}
        </span>
        <PrimaryGradientButton
          title={view.busy === "sign" ? "Proposing…" : "Propose payout"}
          isDisabled={!!view.busy || !proposal || !!problem}
          onClick={() => proposal && onPropose(proposal)}
        />
      </div>
    </div>
  )
}

/** A close or refund counts every parked arrival first, so its slot sum includes them. */
function countedCredits(
  funds: PotFunds,
): Pick<PotProposal, "slotsTotal"> & Partial<Pick<PotProposal, "credits">> {
  return {
    slotsTotal: potSlotsTotal(funds, funds.credits),
    ...(funds.credits.length > 0 && { credits: funds.credits }),
  }
}

/** Custom DAI amounts turned to shares miss the pot by a few units; the last row takes them. */
const ROUNDING_SLACK = 10n ** 6n

function absorbRounding(shares: bigint[], payable: bigint): bigint[] {
  if (shares.some((v) => v < 0n) || shares.length === 0) return shares
  const diff = payable - sum(shares)
  if (diff === 0n || diff > ROUNDING_SLACK || -diff > ROUNDING_SLACK) return shares
  const last = shares[shares.length - 1]! + diff
  return last < 0n ? shares : [...shares.slice(0, -1), last]
}

/** "Flights pot", or "Pot" for a pot with no name. */
export function potLabel(view: Pick<PotView, "params">): string {
  const name = view.params.name?.trim()
  return name ? potTitle(name) : "Pot"
}

function netLabel(net: bigint, fmt: (v: bigint) => string): string {
  return net > 0n ? `owed ${fmt(net)}` : `owes ${fmt(-net)}`
}

/** Why the tab cannot be settled in this payout, in words. */
function tabRefusal(
  netted: Extract<TabPayout, { ok: false }>,
  tags: string[],
  view: Pick<PotView, "who" | "fmt">,
): string {
  if (netted.problem === "outside") {
    return `@${netted.tag} has a balance on the tab but isn't in the pot. Turn off settling to pay out.`
  }
  const slot = tags.findIndex((t) => normalizeGroupTag(t) === netted.tag)
  const who = slot >= 0 ? view.who(slot) : `@${netted.tag}`
  return `${who} owes ${view.fmt(netted.owes)} on the tab, more than their ${view.fmt(
    netted.share,
  )}. Settle up first, or turn off settling.`
}

// ── Refund everyone ─────────────────────────────────────────────────────────

export function PotRefundView({
  view,
  onPropose,
}: {
  view: PotView
  onPropose: (p: PotProposal) => void
}) {
  // Money no slot holds rides the refund as extras: deposits by address go to whoever they belong
  // to, and anything else in proportion to what each member added.
  const slots = potSlotsWithCredits(view.funds)
  const extras = view.saves ? defaultPotShares("added", slots, view.unattributed) : view.byAddress
  const proposal = newPotProposal("refund", view.memberCount, {
    shares: extras,
    ...countedCredits(view.funds),
    approvedActions: view.funds.actions,
  })
  const amounts = slots.map((slot, i) => slot + (extras[i] ?? 0n))
  const problem =
    potShortfall(proposal, view.funds, view.fmt) ?? batchProblem(proposal, view.memberCount)
  return (
    <div className="ww-pay__form" style={{ marginTop: 16, flex: 1 }}>
      <div className="ww-pay__summary">
        {amounts.map((amount, i) => (
          <MemberRow
            key={i}
            seed={view.seed(i)}
            label={view.who(i)}
            trailing={<span className="ww-pot-row__amount">{view.figure(amount)}</span>}
          />
        ))}
      </div>
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <div className="ww-pot-foot">
        <span className="ww-pot-hint" style={{ textAlign: "center" }}>
          Each person gets back what they added. The pot closes after this. {approvalFooter(view)}
        </span>
        <PrimaryGradientButton
          title={view.busy === "sign" ? "Proposing…" : "Propose refund"}
          isDisabled={!!view.busy || !!problem}
          onClick={() => onPropose(proposal)}
        />
      </div>
    </div>
  )
}

// ── One proposal ────────────────────────────────────────────────────────────

export function PotProposalView({
  view,
  group,
  approved,
  undelivered,
  canNudge,
  checkProblem,
  onApprove,
  onRun,
  onDecline,
  onNudge,
  onRepropose,
}: {
  view: PotView
  group: PotProposalGroup
  approved: boolean
  /** This wallet's approval has not reached every member yet. */
  undelivered?: boolean
  canNudge: boolean
  /** Why this wallet's own check of the payment refuses it, once the check has run. */
  checkProblem?: string | null
  onApprove: () => void
  onRun: () => void
  onDecline: () => void
  onNudge: () => void
  /** The proposer's way past a stale fee: the same payment at fresh fees. */
  onRepropose?: () => void
}) {
  const [comment, setComment] = useState("")
  const p = group.proposal
  const signed = group.signers.includes(view.meIdx)
  const counted = view.creatorOnly ? (group.signers.includes(0) ? 1 : 0) : group.signers.length
  const shown = Math.min(counted, view.need)
  const percent = Math.round((shown / view.need) * 100)
  const asker = group.proposer === view.meIdx ? "You asked" : `${view.who(group.proposer)} asks`
  const problem =
    checkProblem ??
    (approved
      ? null
      : potShortfall(p, view.funds, view.fmt) ?? view.groupTab?.payoutProblem?.(p) ?? null)
  // Who asked first, then everyone else in roster order.
  const order = [
    group.proposer,
    ...view.params.members!.map((_, i) => i).filter((i) => i !== group.proposer),
  ]
  const leg = p.action === "pay" && p.legs.length === 1 ? p.legs[0] : undefined
  const after = Math.min(counted + 1, view.need)
  const effect =
    after >= view.need && leg
      ? ` ${view.fmt(leg.amount)} ${
          view.saves ? "leaves savings and goes" : "goes"
        } to ${view.whoAddress(leg.to.toString())}.`
      : after >= view.need
      ? " It runs right away."
      : ""
  const onComment = view.groupTab?.onComment
  // The comment rides the answer: it goes to the group's chat with the approval or decline.
  const answer = (fn: () => void) => () => {
    const text = comment.trim()
    if (text && onComment) {
      void onComment(text).catch((e) => console.warn("[pots] comment not sent", e))
      setComment("")
    }
    fn()
  }
  return (
    <div className="ww-pay__form ww-group-form" style={{ marginTop: 8, gap: 16, flex: 1 }}>
      <div className="ww-pot-hero" style={{ padding: 0, alignItems: "center" }}>
        <GradientInitialAvatar name={view.seed(group.proposer)} size={48} />
        <span className="ww-pot-hero__sub" style={{ fontSize: 13 }}>
          {asker} the pot to
        </span>
        <span className="ww-pot-hero__amount" style={{ fontSize: 28 }}>
          {describePotProposal(
            p,
            view.whoAddress,
            view.fmt,
            view.params.members!.map((m) => m.toString()),
          )}
        </span>
        {p.memo && <span className="ww-pot-hero__sub">"{p.memo}"</span>}
      </div>
      <Card radius={16} padding={16}>
        <div className="ww-pot-row">
          <span style={{ flex: 1 }}>
            <ProgressBar percent={percent} />
          </span>
          <b className="ww-pot-row__amount">
            {shown} of {view.need}
          </b>
        </div>
        {order.map((i) => (
          <div key={i} style={{ marginTop: 10 }}>
            <MemberRow
              seed={view.seed(i)}
              label={view.who(i)}
              trailing={
                <span
                  className="ww-pot-row__status"
                  data-tone={group.signers.includes(i) ? "green" : undefined}
                  style={group.signers.includes(i) ? { fontWeight: 700 } : undefined}
                >
                  {group.signers.includes(i) ? "Approved" : "Waiting"}
                </span>
              }
            />
          </div>
        ))}
      </Card>
      {onComment && !approved && !signed && (
        <TextField
          label="Comment"
          placeholder="Say something to the group"
          value={comment}
          onChange={setComment}
        />
      )}
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <div className="ww-pot-foot">
        {!approved && !signed && !problem && (
          <span className="ww-pot-hint" style={{ textAlign: "center" }}>
            Your approval makes it {after} of {view.need}.{effect}
          </span>
        )}
        {signed && undelivered && (
          <span className="ww-pot-hint" style={{ textAlign: "center" }}>
            Your approval is not delivered yet.
          </span>
        )}
        {onRepropose ? (
          <PrimaryGradientButton
            title={view.busy === "sign" ? "Proposing…" : "Propose again"}
            isDisabled={!!view.busy}
            onClick={onRepropose}
          />
        ) : approved ? (
          <PrimaryGradientButton
            title={view.busy === "execute" ? "Running…" : "Run it now"}
            isDisabled={!!view.busy || !!checkProblem}
            onClick={onRun}
          />
        ) : signed ? (
          <>
            <PrimaryGradientButton
              title="Approved. Waiting for others"
              buttonStyle="dark"
              isDisabled
            />
            <PrimaryGradientButton
              title="Nudge"
              buttonStyle="dark"
              isDisabled={!!view.busy || !canNudge}
              onClick={onNudge}
            />
          </>
        ) : (
          <>
            <PrimaryGradientButton
              title={view.busy === "sign" || view.busy === "execute" ? "Approving…" : "Approve"}
              isDisabled={!!view.busy || !!problem}
              onClick={answer(onApprove)}
            />
            <PrimaryGradientButton
              title="Decline"
              buttonStyle="dark"
              isDisabled={!!view.busy}
              onClick={answer(onDecline)}
            />
          </>
        )}
      </div>
    </div>
  )
}
