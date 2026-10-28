import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { derivePotSigningPubkey } from "../../src/services/paylink/pot/potSigning.js"
import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import { buildGroupPot } from "../../src/xmtp/buildGroupChat.js"
import {
  signGroupMessage,
  signGroupPot,
  verifyGroupPot,
  type GroupPotSigningInput,
} from "../../src/xmtp/groupChatSigning.js"
import { PAYMENT_REQUEST_LINK_MAX_LEN } from "../../src/xmtp/types.js"

// pnpm test src/xmtp/groupPot.test.ts

const pot: GroupPotSigningInput = {
  groupId: "1700000000-ab12cd",
  potFragment: "AbCdEf0123",
  name: "Flights",
  by: "alice",
  startedAt: 1_756_000_000_000,
}

describe("group-pot", () => {
  it("signs the whole announcement and nothing verifies after a change", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const signature = await signGroupPot({ masterSecret: master, pot })
    expect(await verifyGroupPot({ pubkey, pot, signature })).toBe(true)
    for (const over of [
      { groupId: "1700000000-other" },
      { potFragment: "AbCdEf0124" },
      { name: undefined },
      { by: "bob" },
      { startedAt: pot.startedAt + 1 },
    ]) {
      expect(await verifyGroupPot({ pubkey, pot: { ...pot, ...over }, signature })).toBe(false)
    }
    const message = await signGroupMessage({
      masterSecret: master,
      message: { groupId: pot.groupId, id: "m", text: "x", sentBy: "alice", sentAt: 1 },
    })
    expect(await verifyGroupPot({ pubkey, pot, signature: message })).toBe(false)
  })

  it("carries the announcement through build and codec, capped at the link size", () => {
    const signature = `0x${"ab".repeat(64)}`
    const built = buildGroupPot({ ...pot, signature })
    expect(built).toMatchObject({ kind: "group-pot", senderTag: "alice", name: "Flights" })
    const codec = new AztecPaymentRequestCodec()
    expect(codec.decode(codec.encode(built))).toEqual(built)
    expect(codec.fallback(built)).toBe("Group pot")
    expect(() =>
      buildGroupPot({
        ...pot,
        potFragment: "x".repeat(PAYMENT_REQUEST_LINK_MAX_LEN + 1),
        signature,
      }),
    ).toThrow()
  })
})
