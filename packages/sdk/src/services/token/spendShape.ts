import type { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { NotesFilter } from "@aztec-labs/pxe/client/lazy"
import { NoteStatus, type NoteDao } from "@aztec-labs/stdlib/note"
import { OxideTokenContract } from "@obsidion/contracts"

export interface SpendShape {
  notes: bigint[]
  depositTotal: bigint
  balance: bigint
}

export type ShapeUnreadReason = "the notes kept changing" | "the balance stayed below the notes"

export class ShapeUnreadError extends Error {
  constructor(readonly attempts: number, readonly reason: ShapeUnreadReason) {
    super(`Could not read the balance's shape in ${attempts} attempts: ${reason}`)
    this.name = "ShapeUnreadError"
  }
}

export interface SpendShapeWallet {
  getNotes(filter: NotesFilter): Promise<NoteDao[]>
}

export interface SpendShapeToken {
  address: AztecAddress
  methods: {
    balance_of(owner: AztecAddress): {
      simulate(options: { from: AztecAddress }): Promise<{ result: unknown }>
    }
  }
}

export const SPEND_SHAPE_ATTEMPTS = 3

interface ShapeNote {
  id: string
  amount: bigint
}

const sameNotes = (a: ShapeNote[], b: ShapeNote[]) => {
  const ids = new Set(b.map((note) => note.id))
  return a.length === b.length && a.every((note) => ids.has(note.id))
}

const descending = (a: bigint, b: bigint) => (a > b ? -1 : a < b ? 1 : 0)

export async function readSpendShape(
  wallet: SpendShapeWallet,
  token: SpendShapeToken,
  account: AztecAddress,
): Promise<SpendShape> {
  const filter: NotesFilter = {
    contractAddress: token.address,
    owner: account,
    storageSlot: OxideTokenContract.storage.balances.slot,
    status: NoteStatus.ACTIVE,
    scopes: [account],
  }
  const readNotes = async (): Promise<ShapeNote[]> =>
    (await wallet.getNotes(filter)).map((dao) => ({
      id: dao.siloedNullifier.toString(),
      amount: dao.note.items[0]?.toBigInt() ?? 0n,
    }))
  const readBalance = async () =>
    BigInt(String((await token.methods.balance_of(account).simulate({ from: account })).result))
  let reason: ShapeUnreadReason = "the notes kept changing"
  for (let attempt = 0; attempt < SPEND_SHAPE_ATTEMPTS; attempt++) {
    const before = await readNotes()
    const balance = await readBalance()
    const after = await readNotes()
    if (!sameNotes(before, after)) {
      reason = "the notes kept changing"
      continue
    }
    const sum = before.reduce((total, note) => total + note.amount, 0n)
    if (balance < sum) {
      reason = "the balance stayed below the notes"
      continue
    }
    return {
      notes: before.map((note) => note.amount).sort(descending),
      depositTotal: balance - sum,
      balance,
    }
  }
  throw new ShapeUnreadError(SPEND_SHAPE_ATTEMPTS, reason)
}

export const SPEND_ENVELOPE_REFUSALS: readonly RegExp[] = [
  /Balance too low/,
  /Gas settings exceed whitelist max_fee/,
  /(l2|da) gas (limit|used)/i,
  /out of gas/i,
  /exceeds? (the )?gas limit/i,
]

export function isSpendEnvelopeRefusal(err: unknown): boolean {
  const seen = new Set<unknown>()
  let current: unknown = err
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current)
    const message = (current as { message?: unknown }).message
    if (typeof message === "string" && SPEND_ENVELOPE_REFUSALS.some((re) => re.test(message))) {
      return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return typeof err === "string" && SPEND_ENVELOPE_REFUSALS.some((re) => re.test(err))
}
