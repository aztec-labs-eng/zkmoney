import { Fq, Fr } from "@aztec-labs/foundation/curves/bn254"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { jsonStringify } from "@aztec-labs/foundation/json-rpc"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { TxProvingResult } from "@aztec-labs/stdlib/tx"
import { describe, expect, it } from "vitest"
import { nativePxeHost, type NativePxeOpen } from "../src/platform/nativePxe"

type Message = { open?: string; method?: string; args?: string }

/** A web view whose app carries the PXE of Aztec 6, which answers each method from `replies`. */
const app = (replies: Record<string, unknown>, sent: Message[] = []) => ({
  webkit: {
    messageHandlers: {
      zkmPxeV6: {
        postMessage: async (body: Message) => {
          sent.push(body)
          if (body.open !== undefined) return undefined
          const reply = replies[body.method!]
          if (reply instanceof Error) throw reply
          return reply === undefined ? "null" : jsonStringify(reply)
        },
      },
    },
  },
})

const OPTIONS: NativePxeOpen = {
  nodeUrl: "https://node.example",
  l1ChainId: 11155111,
  rollupVersion: 1,
  rollupAddress: "0x00000000000000000000000000000000000000aa",
  proverEnabled: true,
}

const open = (replies: Record<string, unknown>, sent?: Message[], proved = () => {}) =>
  nativePxeHost(app(replies, sent), "6", proved)!.open(OPTIONS)

describe("the app's PXE", () => {
  it.each([
    ["a plain browser", {}, "6"],
    ["an app whose PXE is of another Aztec version", app({}), "7"],
  ])("is absent in %s", (_, scope, major) => {
    expect(nativePxeHost(scope, major, () => {})).toBeUndefined()
  })

  it("opens with the page's options", async () => {
    const sent: Message[] = []
    await open({}, sent)
    expect(sent).toEqual([{ open: JSON.stringify(OPTIONS) }])
  })

  it("registers an account with only the keys the PXE keeps, and reads its address back", async () => {
    const address = await CompleteAddress.random()
    const sent: Message[] = []
    const pxe = await open({ registerAccount: address }, sent)
    const keys = {
      masterNullifierHidingSecretKey: Fq.random(),
      masterIncomingViewingSecretKey: Fq.random(),
      masterOutgoingViewingSecretKey: Fq.random(),
      masterTaggingSecretKey: Fq.random(),
      masterMessageSigningPublicKey: await Point.random(),
      masterFallbackPublicKey: await Point.random(),
      masterMessageSigningSecretKey: Fq.random(),
    }

    const registered = await pxe.registerAccount(keys, Fr.random())

    expect(registered.equals(address)).toBe(true)
    const [sentKeys] = JSON.parse(sent[1]!.args!) as [Record<string, unknown>]
    expect(Object.keys(sentKeys).sort()).toEqual([
      "masterFallbackPublicKey",
      "masterIncomingViewingSecretKey",
      "masterMessageSigningPublicKey",
      "masterNullifierHidingSecretKey",
      "masterOutgoingViewingSecretKey",
      "masterTaggingSecretKey",
    ])
  })

  it("reads a contract it does not know as undefined", async () => {
    const pxe = await open({ getContractInstance: null })
    expect(await pxe.getContractInstance(await AztecAddress.random())).toBeUndefined()
  })

  it("ends the proving step once the proof is back, and not when proving fails", async () => {
    const proof = await TxProvingResult.random()
    let proved = 0
    const pxe = await open({ proveTx: proof }, undefined, () => proved++)
    const result = await pxe.proveTx({} as never, { scopes: [] })
    expect(await result.getTxHash()).toEqual(await proof.getTxHash())
    expect(proved).toBe(1)

    const failure = new Error("Assertion failed")
    const failing = await open({ proveTx: failure }, undefined, () => proved++)
    await expect(failing.proveTx({} as never, { scopes: [] })).rejects.toBe(failure)
    expect(proved).toBe(1)
  })
})
