/**
 * The rails this deploy configures, and every number of their terms. They are deploy parameters:
 * review them before a deploy, and check the AZTEC amounts against the AZTEC price. A configured
 * rail is immutable, so a different number needs a fresh ClaimFPC.
 *
 * An allowance pays a batch's L2 max fee and the max cost of each relay the batch requests: the
 * relay's gas at its price per gas, plus its two tips. A rail's caps bound that price and those
 * tips.
 */
import { RAIL_MIGRATION, RAIL_REGISTERED, RAIL_REGISTRATION, RAIL_VOUCHER } from "@obsidion/sdk"
import {
  migrationLeaves,
  registeredLeaves,
  registrationLeaves,
  voucherLeaves,
  type ClaimFpcRailSpec,
} from "./claimFpcPolicy.js"

/** One AZTEC in base units. */
const AZTEC = 10n ** 18n
/** One day in seconds. */
const DAY = 86_400n

/** The most a relay request pays per L1 gas, base fee and priority fee together: 0.001 AZTEC. */
const MAX_AZTEC_PER_GAS = AZTEC / 1_000n
/** The most a relay request pays per L1 gas on top of the base fee: 0.0002 AZTEC. */
const MAX_PRIORITY_AZTEC_PER_GAS = AZTEC / 5_000n

/** The most a sign-up spends per refill period, on L2 fees and the sweep of its deposit. */
const REGISTRATION_ALLOWANCE = 1_000n * AZTEC
/** The seconds after which a sign-up's allowance refills. */
const REGISTRATION_REFILL_PERIOD = 30n * DAY
/** The most a sign-up's relay request pays its relayer on top of the gas. */
const REGISTRATION_MAX_RELAY_TIP = 250n * AZTEC
/** The most a sign-up's relay request pays the prover of its checkpoint. */
const REGISTRATION_MAX_LATENCY_TIP = 0n

/** The most a registered user spends per refill period, on L2 fees, relays and gifted vouchers. */
const REGISTERED_ALLOWANCE = 500n * AZTEC
/** The seconds after which a registered user's allowance refills. */
const REGISTERED_REFILL_PERIOD = DAY
/** The most a registered user's relay request pays its relayer on top of the gas. */
const REGISTERED_MAX_RELAY_TIP = 250n * AZTEC
/** The most a registered user's relay request pays its checkpoint's prover, to withdraw faster. */
const REGISTERED_MAX_LATENCY_TIP = 400n * AZTEC

/** What a voucher costs its gifter's allowance, and the most its one batch spends. */
const VOUCHER_ALLOWANCE = 250n * AZTEC
/** A voucher never refills: the contract gifts only onto such a rail. */
const VOUCHER_REFILL_PERIOD = 0n
/** The most a voucher's relay request pays its relayer on top of the gas. */
const VOUCHER_MAX_RELAY_TIP = 250n * AZTEC
/** The most a voucher's relay request pays the prover of its checkpoint. */
const VOUCHER_MAX_LATENCY_TIP = 0n

/** The most an account of the previous generation spends per refill period on its upgrade. */
const MIGRATION_ALLOWANCE = 12_000n * AZTEC
/** The seconds after which an upgrading account's allowance refills. */
const MIGRATION_REFILL_PERIOD = 7n * DAY
/** The most an upgrade's relay request pays its relayer on top of the gas. */
const MIGRATION_MAX_RELAY_TIP = 1_000n * AZTEC
/** The most an upgrade's relay request pays the prover of its checkpoint. */
const MIGRATION_MAX_LATENCY_TIP = 0n

/** The deployment's rails, in the order of the `rail_id` that clients resolve by name. */
export const CLAIM_FPC_RAILS: ClaimFpcRailSpec[] = [
  {
    name: RAIL_REGISTRATION,
    gate: "nameClaim",
    allowance: REGISTRATION_ALLOWANCE,
    refillPeriod: REGISTRATION_REFILL_PERIOD,
    maxAztecPerGas: MAX_AZTEC_PER_GAS,
    maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
    maxRelayTip: REGISTRATION_MAX_RELAY_TIP,
    maxLatencyTip: REGISTRATION_MAX_LATENCY_TIP,
    leaves: registrationLeaves,
  },
  {
    name: RAIL_REGISTERED,
    gate: "registration",
    allowance: REGISTERED_ALLOWANCE,
    refillPeriod: REGISTERED_REFILL_PERIOD,
    maxAztecPerGas: MAX_AZTEC_PER_GAS,
    maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
    maxRelayTip: REGISTERED_MAX_RELAY_TIP,
    maxLatencyTip: REGISTERED_MAX_LATENCY_TIP,
    leaves: registeredLeaves,
  },
  // No gate admits a subscriber here: a note arrives only by `gift_voucher`.
  {
    name: RAIL_VOUCHER,
    gate: "none",
    allowance: VOUCHER_ALLOWANCE,
    refillPeriod: VOUCHER_REFILL_PERIOD,
    maxAztecPerGas: MAX_AZTEC_PER_GAS,
    maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
    maxRelayTip: VOUCHER_MAX_RELAY_TIP,
    maxLatencyTip: VOUCHER_MAX_LATENCY_TIP,
    leaves: voucherLeaves,
  },
  {
    name: RAIL_MIGRATION,
    gate: "migration",
    allowance: MIGRATION_ALLOWANCE,
    refillPeriod: MIGRATION_REFILL_PERIOD,
    maxAztecPerGas: MAX_AZTEC_PER_GAS,
    maxPriorityAztecPerGas: MAX_PRIORITY_AZTEC_PER_GAS,
    maxRelayTip: MIGRATION_MAX_RELAY_TIP,
    maxLatencyTip: MIGRATION_MAX_LATENCY_TIP,
    leaves: migrationLeaves,
  },
]
