/** Field elements as the ABI and the proof system exchange them: `0x`-prefixed, 32 bytes. */

const FIELD_HEX = 64

/** Canonical form. Two encodings of the same value must compare equal, so everything is padded. */
export function toField(value: bigint | number | string): string {
  const n = typeof value === "string" ? BigInt(value) : BigInt(value)
  if (n < 0n) throw new Error(`field is negative: ${value}`)
  return `0x${n.toString(16).padStart(FIELD_HEX, "0")}`
}

export function fieldToBigInt(field: string): bigint {
  return BigInt(field)
}

/** A `u32` public input read back as a number. Anything wider is a claim the circuit cannot hold. */
export function fieldToU32(field: string): number {
  const n = BigInt(field)
  if (n > 0xffffffffn) throw new Error(`public input is not a u32: ${field}`)
  return Number(n)
}

export function fieldToBool(field: string): boolean {
  const n = BigInt(field)
  if (n > 1n) throw new Error(`public input is not a bool: ${field}`)
  return n === 1n
}

export const ZERO_FIELD = toField(0)

/** Fields back to the flat 32-bytes-each buffer `verifyProof` takes. Inverse of `deflattenFields`. */
export function flattenFields(fields: readonly string[]): Uint8Array {
  const out = new Uint8Array(fields.length * 32)
  fields.forEach((field, i) => {
    const hex = BigInt(field).toString(16).padStart(FIELD_HEX, "0")
    for (let b = 0; b < 32; b++) out[i * 32 + b] = parseInt(hex.slice(b * 2, b * 2 + 2), 16)
  })
  return out
}

/**
 * A value `execute` returns, flattened in the ABI's declaration order: what a proof's public inputs
 * would be. `abiType` is the artifact's `abi.return_type.abi_type`.
 */
export function flattenReturn(abiType: unknown, value: unknown): string[] {
  const t = abiType as { kind: string; fields?: { name: string; type: unknown }[]; type?: unknown }
  switch (t.kind) {
    case "struct":
      return (t.fields ?? []).flatMap((f) =>
        flattenReturn(f.type, (value as Record<string, unknown>)[f.name]),
      )
    case "array":
      return (value as unknown[]).flatMap((v) => flattenReturn(t.type, v))
    case "boolean":
      return [toField(value === true || value === "0x01" || value === 1 ? 1 : 0)]
    default:
      return [toField(value as string | number)]
  }
}

/** Just enough of `Barretenberg` to hash. Kept structural so this file pulls in no backend. */
interface Poseidon2 {
  poseidon2Hash(command: { inputs: Uint8Array[] }): Promise<{ hash: Uint8Array }>
}

/**
 * `invoice_claim::recursion::commit` over a verification key — what the escrow's proof-tier
 * registry admits.
 *
 * Not the hash bb hands back beside a recursive proof. The Honk recursion constraint carries that
 * one and never reads it, so admitting it would constrain nothing; the escrow recomputes this
 * Poseidon2 in-circuit over the key it actually verifies against.
 */
export async function keyCommitment(api: Poseidon2, vkFields: readonly string[]): Promise<string> {
  const inputs = vkFields.map((field) => flattenFields([field]))
  const { hash } = await api.poseidon2Hash({ inputs })
  return toField(`0x${[...hash].map((b) => b.toString(16).padStart(2, "0")).join("")}`)
}
