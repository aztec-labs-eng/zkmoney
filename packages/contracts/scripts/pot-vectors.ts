/**
 * Prints the PaylinkSplit vectors pinned in `libs/split_link_note/src/test.nr`: one Poseidon2 proposal
 * hash per action over the 35-field layout, the approval message for pot 0x1234 on chain 31337
 * version 1, a payout ticket for slot 1, the immutables, arrival salt and arrival nullifier, and
 * Schnorr signatures by sk 0x0a, 0x0b, 0x0c. Rerun after a layout change and paste the output over
 * the vector block.
 *
 * Run from packages/contracts:
 *   pnpm exec tsx scripts/pot-vectors.ts
 */
import { Fr } from "@aztec/aztec.js/fields"
import { poseidon2Hash } from "@aztec/foundation/crypto/poseidon"
import { Schnorr } from "@aztec/foundation/crypto/schnorr"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"

const POT_PROPOSAL_SEP = 4819n
const POT_APPROVAL_MSG_SEP = 4814n
const ARRIVAL_SALT_SEP = 4823n
const ARRIVAL_NULLIFIER_SEP = 4824n
const PAYOUT_TICKET_SEP = 4825n
const POT_IMMUTABLES_SEP = 4826n
const POT_LEGS = 2
const MAX_MEMBERS = 10
const OUT_FIELDS = 4

const h = async (xs: bigint[]) => (await poseidon2Hash(xs.map((x) => new Fr(x)))).toBigInt()
const hex = (x: bigint) => "0x" + x.toString(16).padStart(64, "0")
const z = (n: number) => Array<bigint>(n).fill(0n)
const pad = (xs: bigint[], n: number) => [...xs, ...z(n - xs.length)]

interface Vector {
  name: string
  action: bigint
  memo: bigint
  supersedes: bigint
  recipients: bigint[]
  legAmounts: bigint[]
  shares: bigint[]
  debits: bigint[]
  out: bigint[]
  slotsTotal: bigint
}

async function main() {
  const metaHash = await h([1n, 2n, 3n, 4n, 5n, 6n, 7n])
  const salt = 0x5a17n
  const validUntil = 1790000000n
  const base = {
    memo: 0n,
    supersedes: 0n,
    recipients: z(POT_LEGS),
    legAmounts: z(POT_LEGS),
    shares: z(MAX_MEMBERS),
    debits: z(MAX_MEMBERS),
    out: z(OUT_FIELDS),
    slotsTotal: 0n,
  }
  const vectors: Vector[] = [
    {
      ...base,
      name: "PAY",
      action: 1n,
      memo: 0x6d656d6fn,
      recipients: [0x2000n, 0x2001n],
      legAmounts: [300n, 200n],
      debits: pad([100n, 100n, 50n], MAX_MEMBERS),
    },
    {
      ...base,
      name: "PAY_OUT",
      action: 1n,
      debits: pad([600n, 400n], MAX_MEMBERS),
      out: [0xabn, 0x77n, 1000n, metaHash],
    },
    {
      ...base,
      name: "CLOSE",
      action: 2n,
      recipients: [0x2000n, 0n],
      legAmounts: [50n, 0n],
      shares: pad([500n, 300n, 150n], MAX_MEMBERS),
      slotsTotal: 1000n,
    },
    {
      ...base,
      name: "REFUND",
      action: 3n,
      shares: pad([0n, 40n, 0n], MAX_MEMBERS),
      slotsTotal: 700n,
    },
    {
      ...base,
      name: "SWEEP",
      action: 6n,
      recipients: [0x101n, 0n],
      legAmounts: [9n, 0n],
      shares: pad([7n, 8n], MAX_MEMBERS),
      slotsTotal: 15n,
    },
    { ...base, name: "CANCEL", action: 7n, supersedes: 0xabcdn },
  ]

  const pot = 0x1234n
  const chainId = 31337n
  const version = 1n
  const schnorr = new Schnorr()
  const sks = [0x0an, 0x0bn, 0x0cn].map((k) => new GrumpkinScalar(k))
  const sign = async (name: string, msg: bigint, i: number) => {
    const sig = await schnorr.constructSignature(new Fr(msg), sks[i])
    const limbs = sig.toLimbFields().map((f: Fr) => f.toString())
    return `global ${name}_SIG${i}: [Field; 4] = [\n    ${limbs.join(",\n    ")},\n];`
  }
  const out: string[] = [`global META_HASH: Field = ${hex(metaHash)};`]
  for (const [i, sk] of sks.entries()) {
    const pk = await schnorr.computePublicKey(sk)
    out.push(`global PK${i}_X: Field = ${pk.x.toString()};`)
    out.push(`global PK${i}_Y: Field = ${pk.y.toString()};`)
  }
  for (const v of vectors) {
    const hash = await h([
      POT_PROPOSAL_SEP,
      v.action,
      salt,
      validUntil,
      v.memo,
      v.supersedes,
      ...v.recipients,
      ...v.legAmounts,
      ...v.shares,
      ...v.debits,
      ...v.out,
      v.slotsTotal,
    ])
    out.push(`global ${v.name}_HASH: Field = ${hex(hash)};`)
    const msg = await h([POT_APPROVAL_MSG_SEP, pot, chainId, version, hash])
    const signers = v.name === "PAY" ? [0, 1, 2] : [0]
    for (const i of signers) out.push(await sign(v.name, msg, i))
  }

  // Payout ticket: slot 1 names executor 0xab, payload 0x77, min_out 900.
  const ticket = await h([
    PAYOUT_TICKET_SEP,
    pot,
    chainId,
    version,
    1n,
    0xabn,
    0x77n,
    900n,
    validUntil,
  ])
  out.push(`global TICKET_MSG: Field = ${hex(ticket)};`)
  out.push(await sign("TICKET", ticket, 1))

  const nhkApp = 0x42n
  out.push(
    `global IMMUTABLES_HASH: Field = ${hex(
      await h([POT_IMMUTABLES_SEP, 1n, 2n, 0x3000n, 0xbeefn]),
    )};`,
  )
  out.push(`global ARRIVAL_SALT_1: Field = ${hex(await h([ARRIVAL_SALT_SEP, nhkApp, 1n]))};`)
  out.push(
    `global ARRIVAL_NULLIFIER: Field = ${hex(await h([ARRIVAL_NULLIFIER_SEP, 0x99n, nhkApp]))};`,
  )
  console.log(out.join("\n"))
}

main()
