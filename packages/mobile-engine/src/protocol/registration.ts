/**
 * The account's registration: the deposit that registers the tag a sign-up claimed, from the
 * address the claim derived until the tag is the account's on Ethereum (MOB-17).
 */

import type { EngineFailure } from "../protocol"
import type { EngineAmount } from "./activity"
import type { AddressBroadcast } from "./deposit"

/**
 * Where the registration stands. "reserved": the deposit is owed. "funding": a burn is on its way
 * to the address. "received": a deposit at the floor is at the address. "sweeping": the relayer
 * is moving it. "claiming": the sweep landed and the registry has yet to show the tag.
 * "crediting": the tag is the account's, and the deposit's credit is reaching the balance.
 * "failed": the registration closed without the tag.
 */
export type RegistrationStage =
  | "reserved"
  | "funding"
  | "received"
  | "sweeping"
  | "claiming"
  | "crediting"
  | "registered"
  | "failed"

/** What the registration asks for, in the deposit token's base units. */
export interface RegistrationAsk {
  /** The deposit to send in all. */
  total: EngineAmount
  /** What the address shows, sweeps included. */
  received: EngineAmount
  /** What is still to send: the total less what was received, never below zero. */
  due: EngineAmount
}

/** The address the registration's deposit goes to, on Ethereum. */
export interface RegistrationAddress {
  address: string
  /** Funds sent before it lands wait at the address. Nothing in the page sends it yet. */
  broadcast: AddressBroadcast
}

/** The account's newest registration on this page. */
export interface EngineRegistration {
  /** The tag it registers. */
  tag: string
  /** Absent while the account's deposits load. */
  stage?: RegistrationStage
  /** Present while the deposit is owed. */
  ask?: RegistrationAsk
  /** Absent once the registration closed. */
  address?: RegistrationAddress
  /** When the claim server stops holding the tag, in ms since 1970. Absent when none is known. */
  reservedUntil?: number
  /** Registrations take no deposits now: the deployment prices none a sweep could take. */
  paused: boolean
  /** The deposit buys the tag, or the tag is the account's: the wallet treats it as named. */
  settled: boolean
  /** Why the last action failed. The next action clears it. */
  failure?: EngineFailure
}

/** One step of the registration. None asks for a signature. */
export type RegistrationAction =
  /** Reads the address and the prices again now, past the back-off a failed read set. */
  { action: "checkAgain" }

export interface RegistrationRequests {
  /** Its reply is null once the action is done: `EngineState.registration` shows the outcome. */
  registrationAction: { params: RegistrationAction; result: null }
}
