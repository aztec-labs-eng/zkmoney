/** The options every dapp send gives `sendTx`: the wait mode the dapp asked for and the hash hook. */
import { describe, expect, it } from "vitest"
import { NO_WAIT } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/aztec.js/tx"
import { dappSendOptions } from "../../../src/services/dapp/dappTx.js"

describe("dappSendOptions", () => {
  it("returns at submit only when the dapp asked for NO_WAIT", () => {
    expect(dappSendOptions({ noWait: true })).toMatchObject({ kind: "send", wait: NO_WAIT })
    expect(dappSendOptions({})).not.toHaveProperty("wait")
  })

  it("names the caller's Operation, so the proof reports its stages under it", () => {
    expect(dappSendOptions({ operationId: "op-1" }).operationId).toBe("op-1")
  })

  it("hands the hash on as text, before the node takes the transaction", async () => {
    const seen: string[] = []
    const opts = dappSendOptions({ onTxHash: (h) => Promise.resolve(void seen.push(h)) })
    const hash = new TxHash(new Fr(7n))
    await opts.onTxHash?.(hash)
    expect(seen).toEqual([hash.toString()])
    expect(dappSendOptions({}).onTxHash).toBeUndefined()
  })
})
