import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { sha256ToField } from "@aztec-labs/foundation/crypto/sha256"
import { Buffer } from "buffer"
import {
  derivePotSigningPubkey,
  signGroupExpenseVoid,
} from "../../src/services/paylink/pot/potSigning.js"
import { AztecPaymentRequestCodec } from "../../src/xmtp/AztecPaymentRequestCodec.js"
import {
  buildGroupMessage,
  buildGroupNudge,
  buildGroupReaction,
  groupMessageRequestId,
  groupNudgeRequestId,
} from "../../src/xmtp/buildGroupChat.js"
import {
  canonicalGroupMessageHash,
  canonicalGroupNudgeHash,
  canonicalGroupReactionHash,
  signGroupMessage,
  signGroupNudge,
  signGroupReaction,
  verifyGroupMessage,
  verifyGroupNudge,
  verifyGroupReaction,
  type GroupMessageSigningInput,
  type GroupNudgeSigningInput,
  type GroupReactionSigningInput,
} from "../../src/xmtp/groupChatSigning.js"
import {
  AztecPaymentRequestContentSchema,
  GROUP_MESSAGE_TEXT_MAX_BYTES,
  PAYMENT_REQUEST_ID_MAX_LEN,
  type AztecPaymentRequestContent,
} from "../../src/xmtp/types.js"

// pnpm test src/xmtp/groupChat.test.ts

const SIG = `0x${"ab".repeat(64)}`
const GROUP = "grp-ski-trip"

const message: GroupMessageSigningInput = {
  groupId: GROUP,
  id: "msg-1",
  text: "Booked the cabin",
  sentBy: "alice",
  sentAt: 1_756_000_000_000,
}

const reaction: GroupReactionSigningInput = {
  groupId: GROUP,
  targetId: "exp-1",
  symbol: "heart",
  action: "add",
  reactedBy: "bob",
  reactedAt: 1_756_000_100_000,
}

const nudge: GroupNudgeSigningInput = {
  groupId: GROUP,
  id: "ndg-1",
  fromTag: "alice",
  toTag: "bob",
  amount: 1500n,
  nudgedAt: 1_756_000_200_000,
}

function prefixed(parts: string[]): Buffer {
  return Buffer.concat(
    parts.map((part) => {
      const bytes = Buffer.from(part, "utf8")
      const len = Buffer.alloc(4)
      len.writeUInt32BE(bytes.length, 0)
      return Buffer.concat([len, bytes])
    }),
  )
}

function schemaFields(kind: AztecPaymentRequestContent["kind"]): string[] {
  type Member = { shape: Record<string, { value?: unknown }> }
  const options = (AztecPaymentRequestContentSchema as unknown as { options: Member[] }).options
  const member = options.find((o) => o.shape.kind?.value === kind)
  if (!member) throw new Error(`no schema member for kind ${kind}`)
  return Object.keys(member.shape).sort()
}

function roundTrip(content: AztecPaymentRequestContent): AztecPaymentRequestContent {
  const codec = new AztecPaymentRequestCodec()
  return codec.decode(codec.encode(content))
}

describe("group chat canonical hashes", () => {
  it("pins the byte layout of each kind", () => {
    const hash = (parts: string[]) => sha256ToField([prefixed(parts)]).toString()
    expect(canonicalGroupMessageHash(message)).toBe(
      hash([
        "obsidion/group-message:1",
        GROUP,
        "msg-1",
        "Booked the cabin",
        "alice",
        "1756000000000",
      ]),
    )
    expect(canonicalGroupReactionHash(reaction)).toBe(
      hash(["obsidion/group-reaction:1", GROUP, "exp-1", "heart", "add", "bob", "1756000100000"]),
    )
    expect(canonicalGroupNudgeHash(nudge)).toBe(
      hash(["obsidion/group-nudge:1", GROUP, "ndg-1", "alice", "bob", "1500", "1756000200000"]),
    )
    expect(canonicalGroupNudgeHash({ ...nudge, amount: undefined })).toBe(
      hash(["obsidion/group-nudge:1", GROUP, "ndg-1", "alice", "bob", "", "1756000200000"]),
    )
  })

  it("changes for every signed field", () => {
    const base = canonicalGroupReactionHash(reaction)
    const variants: GroupReactionSigningInput[] = [
      { ...reaction, groupId: "grp-other" },
      { ...reaction, targetId: "exp-2" },
      { ...reaction, symbol: "fire" },
      { ...reaction, action: "remove" },
      { ...reaction, reactedBy: "carol" },
      { ...reaction, reactedAt: reaction.reactedAt + 1 },
    ]
    for (const v of variants) expect(canonicalGroupReactionHash(v)).not.toBe(base)
    expect(canonicalGroupMessageHash({ ...message, text: "Booked the cabin!" })).not.toBe(
      canonicalGroupMessageHash(message),
    )
  })
})

describe("group chat signatures", () => {
  it("sign and verify with the per-account pot-signing key", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const msgSig = await signGroupMessage({ masterSecret: master, message })
    const rxSig = await signGroupReaction({ masterSecret: master, reaction })
    const ndgSig = await signGroupNudge({ masterSecret: master, nudge })
    expect(msgSig).toMatch(/^0x[0-9a-f]{128}$/)
    expect(await verifyGroupMessage({ pubkey, message, signature: msgSig })).toBe(true)
    expect(await verifyGroupReaction({ pubkey, reaction, signature: rxSig })).toBe(true)
    expect(await verifyGroupNudge({ pubkey, nudge, signature: ndgSig })).toBe(true)
  })

  it("rejects tampering, a foreign key, a cross-group replay and malformed input", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    const signature = await signGroupMessage({ masterSecret: master, message })
    const check = (over: Partial<GroupMessageSigningInput>) =>
      verifyGroupMessage({ pubkey, message: { ...message, ...over }, signature })
    expect(await check({ text: "Booked the hotel" })).toBe(false)
    expect(await check({ groupId: "grp-other" })).toBe(false)
    expect(await check({ sentBy: "bob" })).toBe(false)
    expect(await check({ sentAt: message.sentAt + 1 })).toBe(false)
    const stranger = await derivePotSigningPubkey(Fr.random())
    expect(await verifyGroupMessage({ pubkey: stranger, message, signature })).toBe(false)
    expect(await verifyGroupMessage({ pubkey, message, signature: "0xnope" })).toBe(false)
    expect(await verifyGroupMessage({ pubkey: "0x00", message, signature })).toBe(false)
  })

  it("keeps each kind under its own domain", async () => {
    const master = Fr.random()
    const pubkey = await derivePotSigningPubkey(master)
    // A void over the same strings as a nudge-shaped input still verifies as neither.
    const { signature: voidSig } = await signGroupExpenseVoid({
      masterSecret: master,
      void: { groupId: GROUP, id: "ndg-1", recordedBy: "alice" },
    })
    expect(await verifyGroupNudge({ pubkey, nudge, signature: voidSig })).toBe(false)
    const rxSig = await signGroupReaction({ masterSecret: master, reaction })
    expect(await verifyGroupMessage({ pubkey, message, signature: rxSig })).toBe(false)
    const ndgSig = await signGroupNudge({ masterSecret: master, nudge })
    expect(
      await verifyGroupNudge({ pubkey, nudge: { ...nudge, amount: undefined }, signature: ndgSig }),
    ).toBe(false)
  })
})

describe("group chat wire", () => {
  it("carries every schema field of a message through build and codec", () => {
    const built = buildGroupMessage({
      groupId: GROUP,
      messageId: "msg-1",
      text: "Booked the cabin",
      sentBy: "alice",
      sentAt: message.sentAt,
      signature: SIG,
    })
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-message"))
    expect(built).toMatchObject({
      requestId: groupMessageRequestId(GROUP, "msg-1"),
      senderTag: "alice",
    })
    expect(roundTrip(built)).toEqual(built)
  })

  it("caps message text in UTF-8 bytes", () => {
    const args = {
      groupId: GROUP,
      messageId: "msg-1",
      sentBy: "alice",
      sentAt: 1,
      signature: SIG,
    }
    const atCap = "x".repeat(GROUP_MESSAGE_TEXT_MAX_BYTES)
    expect(buildGroupMessage({ ...args, text: atCap }).kind).toBe("group-message")
    // 71 astral emoji: 71 code points, 284 bytes.
    expect(() => buildGroupMessage({ ...args, text: "\u{1F600}".repeat(71) })).toThrow(
      /UTF-8 bytes/,
    )
    expect(() => buildGroupMessage({ ...args, text: "" })).toThrow()
  })

  it("carries a reaction and refuses a symbol outside the set", () => {
    const args = {
      groupId: GROUP,
      targetId: `0x${"12".repeat(32)}`,
      symbol: "thumbs" as const,
      action: "remove" as const,
      reactedBy: "bob",
      reactedAt: 5,
      signature: SIG,
    }
    const built = buildGroupReaction(args)
    expect(Object.keys(built).sort()).toEqual(schemaFields("group-reaction"))
    expect(roundTrip(built)).toEqual(built)
    expect(built.requestId.length).toBeLessThanOrEqual(PAYMENT_REQUEST_ID_MAX_LEN)
    expect(() =>
      buildGroupReaction({ ...args, symbol: "skull" as unknown as typeof args.symbol }),
    ).toThrow()
  })

  it("carries a nudge with and without an amount", () => {
    const args = {
      groupId: GROUP,
      nudgeId: "ndg-1",
      fromTag: "alice",
      toTag: "bob",
      nudgedAt: 9,
      signature: SIG,
    }
    const withAmount = buildGroupNudge({ ...args, amountAtomic: 1500n })
    expect(Object.keys(withAmount).sort()).toEqual(schemaFields("group-nudge"))
    expect(withAmount).toMatchObject({
      requestId: groupNudgeRequestId(GROUP, "ndg-1"),
      amountAtomic: "1500",
      senderTag: "alice",
    })
    expect(roundTrip(withAmount)).toEqual(withAmount)
    const bare = buildGroupNudge(args)
    expect("amountAtomic" in bare).toBe(false)
    expect(roundTrip(bare)).toEqual(bare)
    expect(() => buildGroupNudge({ ...args, amountAtomic: 0n })).toThrow()
  })
})
