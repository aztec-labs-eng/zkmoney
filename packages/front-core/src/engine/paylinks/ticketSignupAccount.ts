import { WalletError } from "../errors"
import type { Database, Write } from "../store/database"
import type { ReadonlyStore } from "../store/store"

export const TICKET_SIGNUP_PREFIX = "obsidion.ticket-signup.account:"

export const TICKET_SPENT_KEY = "obsidion.ticket-spent"

export interface TicketDeviceKeys {
  ticketSignups: ReadonlyMap<string, string>
  ticketSpent: string | null
  loaded: boolean
}

export interface TicketDevice {
  database: Database
  device: ReadonlyStore<TicketDeviceKeys>
}

export interface TicketSignupAccount {
  credentialId: string
  l2Address: string
  tag?: string
}

export interface TicketSignupCreating {
  phase: "creating"
  attemptId: string
  tag: string
}

export type TicketSignupAttempt = TicketSignupAccount | TicketSignupCreating

const keyFor = (rpId: string, paylinkId: string) => `${TICKET_SIGNUP_PREFIX}${rpId}:${paylinkId}`

export const isTicketSignupCreating = (
  attempt: TicketSignupAttempt | null,
): attempt is TicketSignupCreating => attempt !== null && "phase" in attempt

function signups(device: ReadonlyStore<TicketDeviceKeys>): ReadonlyMap<string, string> {
  const state = device.get()
  if (!state.loaded) throw new WalletError("wallet.notReady")
  return state.ticketSignups
}

function parse(raw: string | undefined): TicketSignupAttempt | null {
  if (raw === undefined) return null
  try {
    const record = JSON.parse(raw)
    if (
      record.phase === "creating" &&
      typeof record.attemptId === "string" &&
      record.attemptId &&
      typeof record.tag === "string" &&
      record.tag
    ) {
      return { phase: "creating", attemptId: record.attemptId, tag: record.tag }
    }
    if (
      typeof record.credentialId !== "string" ||
      !record.credentialId ||
      !/^0x[0-9a-fA-F]{64}$/.test(record.l2Address) ||
      (record.tag !== undefined && typeof record.tag !== "string")
    )
      throw new WalletError("onboarding.signupUnreadable", "invalid account binding")
    return {
      credentialId: record.credentialId,
      l2Address: record.l2Address,
      ...(record.tag !== undefined ? { tag: record.tag } : {}),
    }
  } catch {
    throw new WalletError("onboarding.signupUnreadable")
  }
}

export function loadTicketSignupAttempt(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  paylinkId: string,
): TicketSignupAttempt | null {
  return parse(signups(own.device).get(keyFor(rpId, paylinkId)))
}

export function loadTicketSignupAccount(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  paylinkId: string,
): TicketSignupAccount | null {
  const attempt = loadTicketSignupAttempt(own, rpId, paylinkId)
  if (isTicketSignupCreating(attempt)) throw new WalletError("onboarding.passkeyUnfinished")
  return attempt
}

export async function beginTicketSignupAccount(
  own: TicketDevice,
  rpId: string,
  paylinkId: string,
  tag: string,
): Promise<TicketSignupCreating> {
  const key = keyFor(rpId, paylinkId)
  return own.database.write(async (w) => {
    if (parse(await w.get(key))) throw new WalletError("onboarding.signupExists")
    const attempt: TicketSignupCreating = { phase: "creating", attemptId: crypto.randomUUID(), tag }
    w.put(key, JSON.stringify(attempt))
    return attempt
  })
}

export async function completeTicketSignupAccount(
  own: TicketDevice,
  rpId: string,
  paylinkId: string,
  attemptId: string,
  account: TicketSignupAccount,
): Promise<void> {
  const key = keyFor(rpId, paylinkId)
  await own.database.write(async (w) => {
    const attempt = parse(await w.get(key))
    if (!isTicketSignupCreating(attempt) || attempt.attemptId !== attemptId)
      throw new WalletError("onboarding.attemptInactive")
    w.put(key, JSON.stringify({ ...account, tag: attempt.tag }))
  })
}

export async function restartTicketSignupAccount(
  own: TicketDevice,
  rpId: string,
  paylinkId: string,
  attemptId: string,
): Promise<void> {
  const key = keyFor(rpId, paylinkId)
  await own.database.write(async (w) => {
    const attempt = parse(await w.get(key))
    if (attempt !== null && !isTicketSignupCreating(attempt))
      throw new WalletError("onboarding.signupHasAccount")
    if (attempt === null || attempt.attemptId !== attemptId)
      throw new WalletError("onboarding.attemptRestarted")
    w.remove(key)
  })
}

export function saveTicketSignupAccount(
  own: TicketDevice,
  rpId: string,
  paylinkId: string,
  account: TicketSignupAccount,
): Promise<void> {
  return own.database.write(async (w) => stageTicketSignupAccount(w, rpId, paylinkId, account))
}

export function stageTicketSignupAccount(
  w: Pick<Write, "put">,
  rpId: string,
  paylinkId: string,
  account: TicketSignupAccount,
): void {
  w.put(keyFor(rpId, paylinkId), JSON.stringify(account))
}

export function boundToTicketSignup(
  own: Pick<TicketDevice, "device">,
  rpId: string,
  credentialId: string,
): boolean {
  const prefix = keyFor(rpId, "")
  return [...signups(own.device)].some(([key, raw]) => {
    if (!key.startsWith(prefix)) return false
    try {
      return JSON.parse(raw)?.credentialId === credentialId
    } catch {
      return false
    }
  })
}
