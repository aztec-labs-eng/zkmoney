/**
 * The pot's sub-screens, the same for every pot: add money, the proposal list, the pay, payout and
 * refund composers, and one proposal to approve. The screen owns the data and the signing; these
 * render it and hand back proposals.
 */
import { useEffect, useState } from "react"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  estimatePotBatch,
  newPotProposal,
  POT_MEMO_MAX_BYTES,
  potProposalProblem,
  TX_AMOUNT_CAP,
  type PaylinkParams,
  type PotOutLeg,
  type PotProposal,
} from "@obsidion/sdk"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  normalizeGroupTag,
  parseEscrowAmount,
  SavingsFeeError,
  settleTabInPayout,
  type MemberNet,
  type TabPayout,
} from "@obsidion/front-core"
import {
  AmountChipRow,
  Card,
  GradientToggle,
  PrimaryGradientButton,
  RowChevron,
  SettingsRow,
  TextField,
} from "@obsidion/web-ds"
import { L1AddressText } from "../../ui/L1AddressText"
import { BroadcastStatusRow } from "../broadcasts/BroadcastStatusRow"
import { verifyTag } from "../contacts/registryResolution"
import { ProgressBar } from "../group/groupPot"
import {
  defaultPotDebits,
  defaultPotShares,
  describePotProposal,
  POT_MOVE_ETA,
  POT_MOVE_MINUTES,
  potShortfall,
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
  whoAddress: (address: string) => string
  fmt: (v: bigint) => string
  decimals: number
  funds: PotFunds
  /** What each member put in: contributions plus deposits by address. */
  contributed: bigint[]
  /** What each member still has in the pot: their slot plus deposits by address. */
  added: bigint[]
  /** Deposits by address, per member. */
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
  /** A pot that saves: the burn that lands `dai` with whoever `to` names, and its fees. */
  buildPayment?: (to: PotPayee, dai: bigint) => Promise<{ out: PotOutLeg; fee: bigint }>
  /** A pot that saves: the fees on a payment of `dai`. Stable across renders. */
  paymentFee?: (dai: bigint) => Promise<bigint>
  busy?: string
}

/** Who a pot that saves pays: a roster slot, or someone outside the pot by their tag. */
export type PotPayee = { slot: number } | { recipient: AztecAddress; tag: string }

/** The group a pot was started in, as the group side supplies it. */
export interface PotGroupTab {
  name: string
  /** The tab and the round a payout would settle; absent while the tab cannot be read. */
  settle?: { nets: MemberNet[]; settles: { groupId: string; round: string } }
  /** Why a payout that settles the tab does not match this device's ledger, or null. */
  payoutProblem?: (p: PotProposal) => string | null
  onOpenChat?: () => void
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

function parseAtomic(text: string, decimals: number): bigint | undefined {
  if (text.trim() === "") return undefined
  try {
    return parseEscrowAmount(text, decimals).atomic
  } catch {
    return undefined
  }
}

/** Whole DAI without trailing zeros: "2583", "0.5". */
function daiCount(atomic: bigint, decimals: number): string {
  return formatPlain(atomic, decimals)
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

export function Row({ label, value, tone }: { label: string; value: string; tone?: "green" }) {
  return (
    <div className="ww-pot-row">
      <span className="ww-pot-row__who ww-pot-muted">{label}</span>
      <span className="ww-pot-row__status" data-tone={tone}>
        {value}
      </span>
    </div>
  )
}

function Segmented<T extends string>({
  options,
  value,
  onChange,
}: {
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div className="ww-seg ww-seg--wrap" role="group">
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

// ── Add to the pot ──────────────────────────────────────────────────────────

export function PotAddView({
  view,
  walletBalance,
  depositAddress,
  copied,
  onCopy,
  onAdd,
  feeFor,
  addressProblem,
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
}) {
  const [amount, setAmount] = useState("")
  const parsed = Number.parseFloat(amount)
  const atomic = parseAtomic(amount, view.decimals)
  const fee = useFee(feeFor, atomic)
  const overCap = view.saves && atomic !== undefined && atomic > TX_AMOUNT_CAP
  const underMin = fee.value !== undefined && atomic !== undefined && atomic < fee.value * 10n
  const valid = Number.isFinite(parsed) && parsed > 0 && !overCap && !underMin && !fee.error
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12, marginTop: 16 }}>
      <Card radius={16} padding={16}>
        <div className="ww-pot-label">
          <span className="zkm-field__label">From your balance</span>
        </div>
        <TextField placeholder="0.00" inputMode="decimal" value={amount} onChange={setAmount} />
        <span className="ww-pay__available" style={{ display: "block", margin: "8px 0" }}>
          Available: <b>${walletBalance}</b>
        </span>
        <AmountChipRow
          values={[20, 50, 100]}
          glass={false}
          selectedValue={valid ? parsed : undefined}
          onSelect={(v) => setAmount(String(v))}
        />
        {feeFor && (
          <div className="ww-pay__summary" style={{ marginTop: 12 }}>
            <Row
              label="Fee"
              value={fee.value !== undefined ? `About ${view.fmtDai(fee.value)}` : "…"}
            />
            <Row label="Arrives" value={POT_MOVE_ETA} />
          </div>
        )}
        {overCap && (
          <span className="ww-pot-hint" data-tone="pink">{`Add at most ${daiCount(
            TX_AMOUNT_CAP,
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
        <div style={{ marginTop: 12 }}>
          <PrimaryGradientButton
            title={view.busy === "fund" ? "Adding…" : valid ? `Add $${amount}` : "Add"}
            isDisabled={!!view.busy || !valid}
            onClick={() => onAdd(amount)}
          />
        </div>
      </Card>
      <Card radius={16} padding={16}>
        <div className="ww-pot-label">
          <span className="zkm-field__label">From an Ethereum wallet</span>
        </div>
        <span className="ww-pot-hint">
          {view.saves
            ? `Send DAI on Ethereum. It lands in the pot in about ${POT_MOVE_MINUTES} min.`
            : "Your own address for this pot. Money sent here counts as yours."}
        </span>
        {view.saves && depositAddress?.minimum !== undefined && (
          <span className="ww-pot-hint" style={{ display: "block" }}>
            {`Add at least ${daiCount(
              depositAddress.minimum,
              view.decimals,
            )} DAI. Add at most ${daiCount(TX_AMOUNT_CAP, view.decimals)} DAI at a time.`}
          </span>
        )}
        {depositAddress ? (
          <button
            type="button"
            className="zkm-btn-reset ww-pot-address"
            title={depositAddress.address}
            aria-label={copied ? "Address copied" : "Copy address"}
            onClick={() => onCopy(depositAddress.address)}
          >
            <L1AddressText address={depositAddress.address} />
          </button>
        ) : (
          <span className="ww-pot-hint" style={{ display: "block", marginTop: 8 }}>
            {addressProblem ?? "Getting your address…"}
          </span>
        )}
        {depositAddress && !depositAddress.ready && (
          <BroadcastStatusRow address={depositAddress.address} />
        )}
        {copied && <span className="ww-pot-hint">Copied.</span>}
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
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 16 }}>
      <span className="ww-pot-hint">{rule}</span>
      <SettingsRow
        label={view.groupTab ? "Pay someone in the group" : "Pay someone"}
        labelSize={15}
        description="Cover a booking or a bill."
        onClick={() => onPick("pay")}
        trailing={<RowChevron />}
      />
      <SettingsRow
        label="Pay out and close"
        labelSize={15}
        description="Split what is left between members."
        onClick={() => onPick("close")}
        trailing={<RowChevron />}
      />
      <SettingsRow
        label="Refund everyone"
        labelSize={15}
        description="Each person gets back what they added."
        onClick={() => onPick("refund")}
        trailing={<RowChevron />}
      />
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
        debits: defaultPotDebits(view.funds.slots, atomic),
        ...extra,
      })
    }
    const shares = out?.amount ?? outShares ?? 0n
    return newPotProposal("pay", view.memberCount, {
      debits: defaultPotDebits(view.funds.slots, shares),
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
    outShares !== undefined ? view.funds.cash - (view.saves ? outShares : atomic!) : view.funds.cash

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
    <div className="ww-pay__form" style={{ marginTop: 16 }}>
      <div>
        <div className="ww-pot-label">
          <span className="zkm-field__label">To</span>
        </div>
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
      <TextField
        label="Amount"
        placeholder="0.00"
        inputMode="decimal"
        value={amount}
        onChange={(v: string) => {
          setAmount(v)
          setBuildError(undefined)
        }}
        error={amountError}
      />
      <div className="ww-pay__summary">
        <Row label="Comes out of" value="The pot" />
        <Row label="Pot after" value={view.fmt(after > 0n ? after : 0n)} />
        <Row
          label="Fee"
          value={
            !view.saves
              ? "Covered"
              : fee.value !== undefined
              ? `About ${view.fmtDai(fee.value)}`
              : "…"
          }
        />
        {view.saves && <Row label="Arrives" value={POT_MOVE_ETA} />}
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
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        {approvalFooter(view)}
      </span>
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
  const [custom, setCustom] = useState<string[]>()
  const tab = view.groupTab?.settle
  const tags = view.params.memberTags ?? []
  const [settle, setSettle] = useState(!!tab)
  const payable = view.funds.cash - view.funds.pending
  const base = defaultPotShares(split === "equal" ? "equal" : "added", view.added, payable)
  const asText = (shares: bigint) => formatPlain(view.toDai(shares), view.decimals)
  const parsed =
    split === "custom"
      ? absorbRounding(
          (custom ?? base.map(asText)).map((t) => {
            const dai = parseAtomic(t || "0", view.decimals)
            return dai === undefined ? -1n : view.toShares(dai)
          }),
          payable,
        )
      : base
  const valid = parsed.every((v) => v >= 0n)
  const netted = valid && settle && tab ? settleTabInPayout(parsed, tags, tab.nets) : undefined
  const shares = netted?.ok ? netted.shares : parsed
  const assigned = valid ? shares.reduce((a, b) => a + b, 0n) : undefined
  const netOf = (i: number) =>
    tab?.nets.find((n) => normalizeGroupTag(n.tag) === normalizeGroupTag(tags[i] ?? ""))?.net ?? 0n
  const tabProblem = netted && !netted.ok ? tabRefusal(netted, tags, view) : null

  const proposal: PotProposal | undefined =
    valid && !tabProblem
      ? newPotProposal("close", view.memberCount, {
          shares,
          slotsTotal: sum(view.funds.slots),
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
    <div className="ww-pay__form" style={{ marginTop: 16 }}>
      <div className="ww-pot-hero" style={{ padding: 0 }}>
        <span className="ww-pot-hero__label">To pay out</span>
        <span className="ww-pot-hero__amount">{view.fmt(payable > 0n ? payable : 0n)}</span>
      </div>
      <Segmented<CloseSplit>
        options={[
          { value: "added", label: "As added" },
          { value: "equal", label: "Equal" },
          { value: "custom", label: "Custom" },
        ]}
        value={split}
        onChange={(v) => {
          if (v === "custom" && !custom) setCustom(base.map(asText))
          setSplit(v)
        }}
      />
      <div className="ww-pay__summary">
        {view.params.members!.map((_, i) => (
          <div key={i} className="ww-pot-row">
            <span className="ww-pot-row__who">
              {view.who(i)}{" "}
              <span className="ww-pot-muted">
                Added {view.fmt(view.contributed[i] ?? 0n)}
                {settle && netOf(i) !== 0n ? ` · ${netLabel(netOf(i), view.fmt)}` : ""}
              </span>
            </span>
            {split === "custom" ? (
              <span className="ww-pot-row__field">
                <TextField
                  placeholder="0.00"
                  inputMode="decimal"
                  value={custom?.[i] ?? ""}
                  onChange={(v: string) =>
                    setCustom((prev) => (prev ?? []).map((p, j) => (j === i ? v : p)))
                  }
                />
              </span>
            ) : (
              <span className="ww-pot-row__status">{view.fmt(shares[i] ?? 0n)}</span>
            )}
          </div>
        ))}
      </div>
      {split === "custom" && assigned !== undefined && (
        <span className="ww-pot-hint">
          {view.fmt(assigned)} of {view.fmt(payable)} assigned
        </span>
      )}
      {tab && (
        <div className="ww-pot-row">
          <span className="ww-pot-row__who">Settle the group's tab in this payout</span>
          <GradientToggle
            isOn={settle}
            onChange={setSettle}
            ariaLabel="Settle the group's tab in this payout"
          />
        </div>
      )}
      <span className="ww-pot-hint">The pot closes after this.</span>
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <PrimaryGradientButton
        title={view.busy === "sign" ? "Proposing…" : "Propose payout"}
        isDisabled={!!view.busy || !proposal || !!problem}
        onClick={() => proposal && onPropose(proposal)}
      />
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        {approvalFooter(view)}
      </span>
    </div>
  )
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

function formatPlain(atomic: bigint, decimals: number): string {
  const unit = 10n ** BigInt(decimals)
  const whole = atomic / unit
  const frac = (atomic % unit).toString().padStart(decimals, "0").replace(/0+$/, "")
  return frac ? `${whole}.${frac}` : whole.toString()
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
  const extras = view.saves
    ? defaultPotShares("added", view.funds.slots, view.unattributed)
    : view.byAddress
  const proposal = newPotProposal("refund", view.memberCount, {
    shares: extras,
    slotsTotal: sum(view.funds.slots),
    approvedActions: view.funds.actions,
  })
  const amounts = view.funds.slots.map((slot, i) => slot + (extras[i] ?? 0n))
  const problem =
    potShortfall(proposal, view.funds, view.fmt) ?? batchProblem(proposal, view.memberCount)
  return (
    <div className="ww-pay__form" style={{ marginTop: 16 }}>
      <div className="ww-pay__summary">
        {amounts.map((amount, i) => (
          <Row key={i} label={view.who(i)} value={view.fmt(amount)} />
        ))}
      </div>
      <span className="ww-pot-hint">
        Each person gets back what they added. The pot closes after this.
      </span>
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      <PrimaryGradientButton
        title={view.busy === "sign" ? "Proposing…" : "Propose refund"}
        isDisabled={!!view.busy || !!problem}
        onClick={() => onPropose(proposal)}
      />
      <span className="ww-pot-hint" style={{ textAlign: "center" }}>
        {approvalFooter(view)}
      </span>
    </div>
  )
}

// ── One proposal ────────────────────────────────────────────────────────────

export function PotProposalView({
  view,
  group,
  approved,
  canNudge,
  checkProblem,
  onApprove,
  onRun,
  onDecline,
  onNudge,
}: {
  view: PotView
  group: PotProposalGroup
  approved: boolean
  canNudge: boolean
  /** Why this wallet's own check of the payment refuses it, once the check has run. */
  checkProblem?: string | null
  onApprove: () => void
  onRun: () => void
  onDecline: () => void
  onNudge: () => void
}) {
  const p = group.proposal
  const signed = group.signers.includes(view.meIdx)
  const counted = view.creatorOnly ? (group.signers.includes(0) ? 1 : 0) : group.signers.length
  const percent = Math.round((Math.min(counted, view.need) / view.need) * 100)
  const asker = group.proposer === view.meIdx ? "You asked" : `${view.who(group.proposer)} asks`
  const problem =
    checkProblem ??
    (approved
      ? null
      : potShortfall(p, view.funds, view.fmt) ?? view.groupTab?.payoutProblem?.(p) ?? null)
  return (
    <div className="ww-pay__form" style={{ marginTop: 16 }}>
      <div className="ww-pot-hero" style={{ padding: 0 }}>
        <span className="ww-pot-hero__label">{asker} the pot to</span>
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
          <span className="ww-pot-row__status">
            {Math.min(counted, view.need)} of {view.need}
          </span>
        </div>
        {view.params.members!.map((_, i) => (
          <Row
            key={i}
            label={view.who(i)}
            value={group.signers.includes(i) ? "Approved" : "Waiting"}
            tone={group.signers.includes(i) ? "green" : undefined}
          />
        ))}
      </Card>
      {problem && (
        <span className="ww-pot-hint" data-tone="pink">
          {problem}
        </span>
      )}
      {approved ? (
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
            onClick={onApprove}
          />
          <PrimaryGradientButton
            title="Decline"
            buttonStyle="dark"
            isDisabled={!!view.busy}
            onClick={onDecline}
          />
        </>
      )}
    </div>
  )
}
