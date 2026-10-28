/**
 * Signing for a group's chat kinds: messages, reactions and nudges. Same key and byte layout as the
 * ledger kinds in `potSigning` (`u32be(len) || utf8` per element, sha256 into a field), each under
 * its own frozen domain, so no chat signature verifies as a ledger entry or as another chat kind.
 *
 *   group-message   domain, groupId, id, text, sentBy, sentAt
 *   group-reaction  domain, groupId, targetId, symbol, action, reactedBy, reactedAt
 *   group-nudge     domain, groupId, id, fromTag, toTag, amount ("" when absent), nudgedAt
 *   group-pot       domain, groupId, potFragment, name ("" when absent), by, startedAt
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { Schnorr } from "@aztec-labs/foundation/crypto/schnorr"
import type { Point } from "@aztec-labs/foundation/curves/grumpkin"
import {
  canonicalHash,
  derivePotSigningKey,
  encodePotSignature,
  verifyOver,
} from "../services/paylink/pot/potSigning.js"
import type { GroupReactionActionWire, GroupReactionSymbolWire } from "./types.js"

const GROUP_MESSAGE_DOMAIN = "obsidion/group-message:1"
const GROUP_REACTION_DOMAIN = "obsidion/group-reaction:1"
const GROUP_NUDGE_DOMAIN = "obsidion/group-nudge:1"
const GROUP_POT_DOMAIN = "obsidion/group-pot:1"

export interface GroupMessageSigningInput {
  groupId: string
  /** `messageId` on the wire. */
  id: string
  text: string
  sentBy: string
  sentAt: number
}

export interface GroupReactionSigningInput {
  groupId: string
  targetId: string
  symbol: GroupReactionSymbolWire
  action: GroupReactionActionWire
  reactedBy: string
  reactedAt: number
}

export interface GroupNudgeSigningInput {
  groupId: string
  /** `nudgeId` on the wire. */
  id: string
  fromTag: string
  toTag: string
  /** Base units. Absent when the nudge names no amount. */
  amount?: bigint | string
  nudgedAt: number
}

export interface GroupPotSigningInput {
  groupId: string
  potFragment: string
  name?: string
  by: string
  startedAt: number
}

const decimal = (value: bigint | string | number): string => BigInt(value).toString()

function messageField(input: GroupMessageSigningInput): Fr {
  return canonicalHash(GROUP_MESSAGE_DOMAIN, [
    input.groupId,
    input.id,
    input.text,
    input.sentBy,
    decimal(input.sentAt),
  ])
}

function reactionField(input: GroupReactionSigningInput): Fr {
  return canonicalHash(GROUP_REACTION_DOMAIN, [
    input.groupId,
    input.targetId,
    input.symbol,
    input.action,
    input.reactedBy,
    decimal(input.reactedAt),
  ])
}

function nudgeField(input: GroupNudgeSigningInput): Fr {
  return canonicalHash(GROUP_NUDGE_DOMAIN, [
    input.groupId,
    input.id,
    input.fromTag,
    input.toTag,
    input.amount === undefined ? "" : decimal(input.amount),
    decimal(input.nudgedAt),
  ])
}

function potField(input: GroupPotSigningInput): Fr {
  return canonicalHash(GROUP_POT_DOMAIN, [
    input.groupId,
    input.potFragment,
    input.name ?? "",
    input.by,
    decimal(input.startedAt),
  ])
}

async function sign(masterSecret: Fr, msg: Fr): Promise<string> {
  return encodePotSignature(
    await new Schnorr().constructSignature(msg, derivePotSigningKey(masterSecret)),
  )
}

/** `0x` + 64 hex. */
export function canonicalGroupMessageHash(input: GroupMessageSigningInput): string {
  return messageField(input).toString()
}

export function canonicalGroupReactionHash(input: GroupReactionSigningInput): string {
  return reactionField(input).toString()
}

export function canonicalGroupNudgeHash(input: GroupNudgeSigningInput): string {
  return nudgeField(input).toString()
}

export function signGroupMessage(args: {
  masterSecret: Fr
  message: GroupMessageSigningInput
}): Promise<string> {
  return sign(args.masterSecret, messageField(args.message))
}

export function signGroupReaction(args: {
  masterSecret: Fr
  reaction: GroupReactionSigningInput
}): Promise<string> {
  return sign(args.masterSecret, reactionField(args.reaction))
}

export function signGroupNudge(args: {
  masterSecret: Fr
  nudge: GroupNudgeSigningInput
}): Promise<string> {
  return sign(args.masterSecret, nudgeField(args.nudge))
}

/** False for any malformed input; never throws. */
export function verifyGroupMessage(args: {
  pubkey: Point | string
  message: GroupMessageSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => messageField(args.message))
}

/** False for any malformed input; never throws. */
export function verifyGroupReaction(args: {
  pubkey: Point | string
  reaction: GroupReactionSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => reactionField(args.reaction))
}

/** False for any malformed input; never throws. */
export function verifyGroupNudge(args: {
  pubkey: Point | string
  nudge: GroupNudgeSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => nudgeField(args.nudge))
}

export function signGroupPot(args: {
  masterSecret: Fr
  pot: GroupPotSigningInput
}): Promise<string> {
  return sign(args.masterSecret, potField(args.pot))
}

/** False for any malformed input; never throws. */
export function verifyGroupPot(args: {
  pubkey: Point | string
  pot: GroupPotSigningInput
  signature: string
}): Promise<boolean> {
  return verifyOver(args.pubkey, args.signature, () => potField(args.pot))
}
