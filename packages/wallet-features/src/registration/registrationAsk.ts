/**
 * The two prices of one registration. The ask is the deposit the wallets present: a build-time
 * figure, there before any read. The schedule is what the chain enforces, and
 * `registrationFloor` in `@obsidion/core/constants` is the rule that turns it into the least
 * deposit the chain takes.
 *
 * A schedule reaching these functions is either the figures or undefined: none signed, or the read
 * still out. The `registrationSchedule` query adds a third state, null, for a deployment that
 * prices no registration at all. `registrationScheduleForSipa` answers the SIPA deposit lane with
 * its own states, named on `RegistrationScheduleAnswer`.
 *
 * A leaf: no React, no viem, no sdk, so the quote rules are reachable from anywhere that prices a
 * registration without dragging a wallet runtime in behind them.
 */
import type { RegistrationKind, RegistrationSchedule } from "@obsidion/core/types"

/**
 * What the quote rules read of their front: what its build asks each kind to deposit, the setting
 * that overrides that ask, and core's `registrationFloor`, which Hermes cannot load.
 */
export interface AskRules {
  /** What a registration of `kind` is asked to deposit here, in base units. */
  askedTotal(kind: RegistrationKind): bigint
  /** Where `kind`'s ask is set, named in the report a short ask raises. */
  askOverrideName(kind: RegistrationKind): string
  registrationFloor(schedule: RegistrationSchedule): bigint
}

/** The open registration's ask, priced as the registration sheet prices it, and what its address holds. */
export interface RegistrationAsk {
  /** The asked total, undefined while it is read. */
  total?: bigint
  /** The least the registration's sweep accepts, undefined while it is read. */
  floor?: bigint
  /** What the sweep takes before crediting: the registration fee. */
  spent?: bigint
  /** Already at the address. */
  seen: bigint
  /** What is left to send, once part of the total is at the address. */
  remaining?: bigint
}

/** The shape both a fresh NameClaim and the stored terms share: the signed schedule, or nothing. */
type ClaimTerms = { fee?: string; minDeposit?: string } | null | undefined

/**
 * A signed quote that prices the tag at nothing. That is a claim server running without a
 * schedule configured, not a free registration, so neither its amounts nor its waiver are usable.
 */
export function termsUnpriced(terms: ClaimTerms): boolean {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return false
  return BigInt(terms.fee) === 0n && BigInt(terms.minDeposit) === 0n
}

/**
 * What the claim committed to, when it committed to anything usable. Signed amounts outrank the
 * deployment's own schedule, so an unpriced quote has to fall through rather than win at zero.
 */
export function signedSchedule(terms: ClaimTerms): RegistrationSchedule | undefined {
  if (terms?.fee === undefined || terms.minDeposit === undefined) return undefined
  if (termsUnpriced(terms)) return undefined
  return { min: BigInt(terms.minDeposit), fee: BigInt(terms.fee) }
}

/**
 * The schedule that prices one registration: the signed one, else the deployment's, and only while
 * it names the fee the address commits to. A schedule priced otherwise cannot register that
 * address, so it prices nothing here and the surface falls back to the committed fee alone.
 */
export function scheduleForRecord(
  terms: ClaimTerms,
  chainAmounts: RegistrationSchedule | undefined,
  committedFee: bigint | undefined,
): RegistrationSchedule | undefined {
  const names = (schedule: RegistrationSchedule | undefined) =>
    schedule !== undefined && (committedFee === undefined || schedule.fee === committedFee)
      ? schedule
      : undefined
  return names(signedSchedule(terms)) ?? names(chainAmounts)
}

/**
 * The deployment's immutable schedule prices a registration only here: the account service signed
 * a claim for it (its deadline is on the record) and that claim carried no usable schedule. With
 * no claim, and after a sign that failed, the registration has no price to show at all.
 */
export function signedWithoutSchedule(
  terms: { deadline?: number; fee?: string; minDeposit?: string } | null | undefined,
): boolean {
  if (!terms?.deadline) return false
  return signedSchedule(terms) === undefined
}

/**
 * The one place the earned schedule's two other names become the kind: `reduced` on the claim
 * server's wire terms, `feeWaived` on the stored record.
 */
export function registrationKind(earned: boolean | undefined): RegistrationKind {
  return earned === true ? "earned_tag" : "standard"
}

/**
 * A signed schedule whose floor outgrew what its kind is asked to deposit. Nothing here can quote
 * it: the prompt would name a figure the registry refuses.
 */
export function floorExceedsAsk(
  rules: AskRules,
  schedule: RegistrationSchedule,
  kind: RegistrationKind,
): boolean {
  return rules.registrationFloor(schedule) > rules.askedTotal(kind)
}

/**
 * The kind one registration is quoted as, decided once for every surface that prices it. A waived
 * tag whose floor outgrew the earned ask is quoted on the standard schedule, since the registry
 * would refuse the earned one. With no schedule at all the hint stands, since the ask needs none.
 */
export function quotedRegistrationKind(
  rules: AskRules,
  feeWaived: boolean | undefined,
  schedule: RegistrationSchedule | undefined,
): RegistrationKind {
  if (feeWaived !== true) return "standard"
  if (schedule === undefined) return "earned_tag"
  return floorExceedsAsk(rules, schedule, "earned_tag") ? "standard" : "earned_tag"
}

/** The figures a registration prompt needs, priced apart. */
export interface RegistrationQuote {
  /** The deposit to ask for. Always known. */
  total: bigint
  /** The tag price the deposit covers, or for a waived tag the relayer's cut. Needs a schedule. */
  fee?: bigint
  /** The least the chain accepts. Needs a schedule. */
  floor?: bigint
}

/**
 * A schedule whose floor outgrew the standard ask is misconfigured; each one read or signed says
 * so. An earned ask under the floor is quoted on the standard schedule instead.
 */
export function reportShortAsk(rules: AskRules, schedule: RegistrationSchedule): void {
  const floor = rules.registrationFloor(schedule)
  const total = rules.askedTotal("standard")
  if (floor > total)
    console.error(
      `the standard registration deposit this build asks for (${total}) does not cover this ` +
        `deployment's floor (${floor}); raise ${rules.askOverrideName("standard")}`,
    )
}

/**
 * What to show for one registration of `kind`: the total its kind is asked for, and the schedule's
 * own figures once they are known. Anything the total carries above `fee` lands in the opening
 * balance.
 *
 * A schedule whose floor outgrew the asked total is a configuration error, which `reportShortAsk`
 * reports; this quotes the floor rather than a figure the registry refuses.
 */
export function registrationQuote(
  rules: AskRules,
  schedule: RegistrationSchedule | undefined,
  kind: RegistrationKind = "standard",
): RegistrationQuote {
  const total = rules.askedTotal(kind)
  if (schedule === undefined) return { total }
  const floor = rules.registrationFloor(schedule)
  if (floor > total) return { total: floor, fee: schedule.fee, floor }
  return { total, fee: schedule.fee, floor }
}

/**
 * What funds one registration. An external deposit at its kind's ask, or the paylink whose golden
 * ticket bought it. Read before any price is quoted: a ticket has a burn, not an ask, and a reduced
 * flag alone cannot tell the two apart.
 */
export type RegistrationOffer =
  | { kind: RegistrationKind; funding: "external_deposit" }
  | {
      kind: "golden_ticket"
      funding: "paylink"
      /** The link, secret-free, as `linkIdentity` names it. */
      paylinkId: string
      /** The last re-sign quoted terms the link cannot pay; nothing claims it until renewed. */
      blocked: boolean
    }

/** The stored terms' funding. The ticket binding outranks the reduced flag. */
export function registrationOffer(
  terms:
    | {
        fee?: string
        minDeposit?: string
        feeWaived?: boolean
        paylinkFunded?: boolean
        paylinkId?: string
        paylinkBlocked?: boolean
      }
    | null
    | undefined,
): RegistrationOffer {
  if (terms?.paylinkFunded === true && terms.paylinkId) {
    return {
      kind: "golden_ticket",
      funding: "paylink",
      paylinkId: terms.paylinkId,
      blocked: terms.paylinkBlocked === true,
    }
  }
  const waived = !termsUnpriced(terms) && terms?.feeWaived === true
  return { kind: registrationKind(waived), funding: "external_deposit" }
}

/** Wire terms a link's burn can fund: they price a sweep, which a zero fee never does. */
export function wireTermsFundLink(
  terms: { fee?: string; minDeposit?: string } | null | undefined,
): boolean {
  if (terms?.fee === undefined) return false
  return !termsUnpriced(terms) && BigInt(terms.fee) > 0n
}

/**
 * Wire terms a paylink's ticket bought: the signer marked them a ticket and a burn can fund them. A
 * reduced flag alone is an earned tag, not a ticket.
 */
export function wireTermsFundTicket(
  terms:
    | { fee?: string; minDeposit?: string; reduced?: boolean; ticket?: boolean }
    | null
    | undefined,
): boolean {
  return terms?.ticket === true && wireTermsFundLink(terms)
}

/**
 * What a ticket's signed fee charges for the tag itself: the part above the live sweep fee.
 * Waived means exactly the sweep fee. Undefined until that fee is read, so an unread figure is
 * never shown as free.
 */
export function ticketTagCharge(
  schedule: RegistrationSchedule,
  sweepFee: bigint | undefined,
): bigint | undefined {
  if (sweepFee === undefined) return undefined
  return schedule.fee > sweepFee ? schedule.fee - sweepFee : 0n
}
