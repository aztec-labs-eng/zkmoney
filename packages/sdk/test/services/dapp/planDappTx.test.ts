/**
 * Planning a dapp transaction: which authorizations the user signs, which token the calls move, and
 * which batches the sponsored pipeline refuses before any passkey prompt.
 */
import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import {
  CallAuthorizationRequest,
  computeInnerAuthWitHash,
} from "@aztec-labs/aztec.js/authorization"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionSelector } from "@aztec-labs/stdlib/abi"
import { computeVarArgsHash } from "@aztec-labs/stdlib/hash"
import {
  checkBatch,
  DappTxRefusedError,
  type DescribedCall,
  readAuthorizations,
  singleToken,
  tokensMoved,
} from "../../../src/services/dapp/dappTx.js"
import {
  INTENT_HASHES_LEN,
  MAX_SPONSORED_CALLS,
} from "../../../src/feePaymentMethod/claimFpc/sponsoredCall.js"

const addr = (b: string) => AztecAddress.fromStringUnsafe(`0x${b.repeat(32)}`)
const USER = addr("01")
const OTHER = addr("02")
const FPC = addr("03")
const TOKEN = addr("0a")
const DEX = addr("0b")
const CHAIN = { chainId: new Fr(31337n), version: new Fr(1n) }

/** The offchain effect aztec-nr's `authorize_once` emits, on `contract`, for `fn(args)`. */
async function authorization(contract: AztecAddress, fn: string, args: Fr[], onBehalfOf = USER) {
  const functionSelector = await FunctionSelector.fromSignature(fn)
  const argsHash = await computeVarArgsHash(args)
  const innerHash = await computeInnerAuthWitHash([
    FPC.toField(),
    functionSelector.toField(),
    argsHash,
  ])
  const selector = await CallAuthorizationRequest.getSelector()
  const data = [
    selector.toField(),
    innerHash,
    onBehalfOf.toField(),
    FPC.toField(),
    functionSelector.toField(),
    argsHash,
    ...args,
  ]
  return { contractAddress: contract, data }
}

const describe_ = (
  to: AztecAddress,
  selector: FunctionSelector,
  args: Fr[],
): Promise<DescribedCall> =>
  Promise.resolve({
    contract: to.toString(),
    selector: selector.toString(),
    args: [],
    fields: args.map((a) => a.toString()),
  })

describe("readAuthorizations", () => {
  it("describes each authorization the calls ask for, in order, with its caller", async () => {
    const effects = [
      await authorization(TOKEN, "transfer_to_public(Field)", [new Fr(5n)]),
      await authorization(DEX, "swap(Field)", [new Fr(9n)]),
    ]
    const { intents, authorizations } = await readAuthorizations(effects, USER, CHAIN, describe_)
    expect(intents).toHaveLength(2)
    expect(authorizations.map((a) => a.contract)).toEqual([TOKEN.toString(), DEX.toString()])
    expect(authorizations.map((a) => a.fields)).toEqual([
      [new Fr(5n).toString()],
      [new Fr(9n).toString()],
    ])
    expect(authorizations.every((a) => a.caller === FPC.toString())).toBe(true)
  })

  it("signs a repeated authorization once", async () => {
    const effect = await authorization(TOKEN, "transfer_to_public(Field)", [new Fr(5n)])
    const { intents, authorizations } = await readAuthorizations(
      [effect, effect],
      USER,
      CHAIN,
      describe_,
    )
    expect(intents).toHaveLength(1)
    expect(authorizations).toHaveLength(1)
  })

  it("refuses an authorization for another account", async () => {
    const effect = await authorization(TOKEN, "transfer_to_public(Field)", [new Fr(5n)], OTHER)
    await expect(readAuthorizations([effect], USER, CHAIN, describe_)).rejects.toBeInstanceOf(
      DappTxRefusedError,
    )
  })

  it("skips effects that are not well-formed authorization requests", async () => {
    const good = await authorization(TOKEN, "transfer_to_public(Field)", [new Fr(5n)])
    const tampered = { ...good, data: [...good.data.slice(0, 6), new Fr(6n)] }
    const other = { contractAddress: TOKEN, data: [new Fr(1n), new Fr(2n)] }
    const { intents } = await readAuthorizations([other, tampered, good], USER, CHAIN, describe_)
    expect(intents).toHaveLength(1)
  })
})

describe("tokensMoved", () => {
  const t1 = { address: TOKEN }
  const t2 = { address: DEX }
  const none = { nullifiedNotes: [], createdNotes: [], withdrawals: [], deposits: [] }
  const collector =
    (by: Record<string, Partial<typeof none> | "untouched" | Error>) => (a: AztecAddress) => {
      const v = by[a.toString()]
      if (v === "untouched") throw new Error("No accounting effects found for token")
      if (v instanceof Error) throw v
      return { ...none, ...v } as never
    }

  it("finds the token whose notes the calls spend or create", () => {
    const got = tokensMoved(
      [t1, t2],
      [],
      collector({
        [TOKEN.toString()]: { createdNotes: [1] as never },
        [DEX.toString()]: "untouched",
      }),
    )
    expect(got).toEqual({ moved: [t1], withdraws: false })
  })

  it("reports a withdrawal to L1", () => {
    const got = tokensMoved(
      [t1],
      [],
      collector({ [TOKEN.toString()]: { withdrawals: [1] as never } }),
    )
    expect(got.withdraws).toBe(true)
  })

  it("passes on any other collector failure", () => {
    const corrupt = new Error("corrupt effect")
    expect(() => tokensMoved([t1], [], collector({ [TOKEN.toString()]: corrupt }))).toThrow(corrupt)
  })

  it("refuses a batch that moves two tokens", () => {
    expect(singleToken([t1])).toBe(t1)
    expect(singleToken([])).toBeUndefined()
    expect(() => singleToken([t1, t2])).toThrow(DappTxRefusedError)
  })
})

describe("checkBatch", () => {
  it("refuses no authorization, too many intents, and too many calls", () => {
    expect(() => checkBatch(0, 1, false)).toThrow(DappTxRefusedError)
    expect(() => checkBatch(INTENT_HASHES_LEN + 1, 1, false)).toThrow(DappTxRefusedError)
    const callsThatFit = MAX_SPONSORED_CALLS - 1
    expect(() => checkBatch(1, callsThatFit, false)).not.toThrow()
    // A moving token adds publish_da to the batch.
    expect(() => checkBatch(1, callsThatFit, true)).toThrow(DappTxRefusedError)
    expect(() => checkBatch(INTENT_HASHES_LEN, 1, true)).not.toThrow()
  })
})
