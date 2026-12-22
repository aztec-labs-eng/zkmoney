import { WalletError } from "@obsidion/core/errors"
import type { MintedRequestLink, ReceiveCode, ReceiveCodes } from "@obsidion/front-core/headless"
import { plainDecimal } from "../money"

type Address = `0x${string}`

const DAY_MS = 86_400_000

export const CODE_ADDRESS_MAX_AGE_MS = 2 * DAY_MS

export const CODE_LIFETIME_MS = 7 * DAY_MS

export interface ReadyAddress {
  address: Address
  day: number
}

export interface CodeForm {
  amountInput: string
  noteInput: string
}

export interface CodeDeps {
  codes: ReceiveCodes
  id: string
  requester?: string
  readyAddress(): Promise<ReadyAddress | null>
  mint(
    args: CodeForm & { sipaAddress?: Address; durationMs: number; now: number },
  ): Promise<MintedRequestLink>
  cancel(requestId: string): Promise<unknown>
  list(requestId: string): Promise<unknown>
  paid(code: ReceiveCode): Promise<boolean>
}

export const receiveCodeId = (networkId: string, tag: string) => `${networkId}.${tag}`

function mintedForOtherAccount(code: ReceiveCode, requester?: string): boolean {
  return !!requester && code.requester?.toLowerCase() !== requester.toLowerCase()
}

export function codeIsStale(code: ReceiveCode, now: number, requester?: string): boolean {
  if (code.expiresAt <= now || mintedForOtherAccount(code, requester)) return true
  return code.day !== undefined && code.day <= (now - CODE_ADDRESS_MAX_AGE_MS) / DAY_MS
}

export function codeNeedsReplacing(code: ReceiveCode, now: number, requester?: string): boolean {
  return !code.address || codeIsStale(code, now, requester)
}

export async function replaceCode(
  deps: CodeDeps,
  previous: ReceiveCode | null,
  next: { ready: ReadyAddress | null; form: CodeForm; previousPaid?: boolean },
  now: number,
): Promise<ReceiveCode> {
  const minted = await deps.mint({
    ...next.form,
    sipaAddress: next.ready?.address,
    durationMs: CODE_LIFETIME_MS,
    now,
  })
  const code: ReceiveCode = {
    requestId: minted.row.id,
    url: minted.url,
    amountAtomic: minted.row.amountAtomic,
    tokenDecimals: minted.row.tokenDecimals,
    note: minted.note,
    address: next.ready?.address,
    day: next.ready?.day,
    expiresAt: minted.row.expiresAt ?? now + CODE_LIFETIME_MS,
    requester: minted.row.requesterAddress,
    ...(!next.previousPaid && previous?.listed && { listed: previous.listed }),
  }
  await deps.codes.put(deps.id, code)
  if (!previous) return code
  if (!next.previousPaid) {
    if (previous.requestId !== previous.listed) await deps.cancel(previous.requestId)
  } else if (previous.listed && previous.listed !== previous.requestId) {
    await deps.cancel(previous.listed)
  }
  return code
}

export async function listCode(deps: CodeDeps, requestId: string): Promise<ReceiveCode> {
  const code = await deps.codes.get(deps.id)
  if (!code) throw new WalletError("wallet.notReady", "no receive code")
  if (code.requestId !== requestId || code.listed === requestId) return code
  await deps.list(requestId)
  await deps.codes.put(deps.id, { ...code, listed: requestId })
  if (code.listed) await deps.cancel(code.listed)
  return { ...code, listed: requestId }
}

const BLANK_FORM: CodeForm = { amountInput: "", noteInput: "" }

export function codeAmountInput(code: Pick<ReceiveCode, "amountAtomic" | "tokenDecimals">): string {
  const atomic = BigInt(code.amountAtomic)
  return atomic > 0n ? plainDecimal({ atomic, decimals: code.tokenDecimals }) : ""
}

const formOf = (code: ReceiveCode | null): CodeForm => ({
  amountInput: code ? codeAmountInput(code) : "",
  noteInput: code?.note ?? "",
})

export async function currentCode(deps: CodeDeps, now: number): Promise<ReceiveCode> {
  const code = await deps.codes.get(deps.id)
  if (code && (await deps.paid(code))) return nextCode(deps, code, now)
  const good = code && !codeIsStale(code, now, deps.requester) ? code : null
  if (good?.address) return good
  const ready = await deps.readyAddress()
  if (good && !ready) return good
  return replaceCode(deps, code, { ready, form: formOf(code) }, now)
}

export async function openCode(deps: CodeDeps, now: number): Promise<ReceiveCode> {
  const code = await deps.codes.get(deps.id)
  if (
    !code ||
    (BigInt(code.amountAtomic) === 0n && !code.note) ||
    codeIsStale(code, now, deps.requester)
  )
    return currentCode(deps, now)
  if (await deps.paid(code)) return nextCode(deps, code, now)
  return clearCode(deps, now)
}

export function clearCode(deps: CodeDeps, now: number): Promise<ReceiveCode> {
  return setCodeAmount(deps, BLANK_FORM, now)
}

export async function setCodeAmount(
  deps: CodeDeps,
  form: CodeForm,
  now: number,
): Promise<ReceiveCode> {
  const code = await deps.codes.get(deps.id)
  const ready =
    code?.address && code.day !== undefined && !mintedForOtherAccount(code, deps.requester)
      ? { address: code.address, day: code.day }
      : await deps.readyAddress()
  return replaceCode(deps, code, { ready, form }, now)
}

export async function nextCode(
  deps: CodeDeps,
  paid: ReceiveCode,
  now: number,
): Promise<ReceiveCode> {
  const ready = await deps.readyAddress()
  return replaceCode(deps, paid, { ready, form: BLANK_FORM, previousPaid: true }, now)
}
