// @vitest-environment node
/**
 * The witness that opens the registered rail's allowance: the NamePortal's message that the
 * wallet's key holds its name, found in the Inbox the profile's portal names.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  // The Inbox scan, as a search of the messages the fake L1 holds.
  findRegistrationMessage: async (
    inbox: { address: string; client: ReturnType<typeof fakeL1> },
    _node: unknown,
    target: RegistrationMessageTarget,
    opts: FindRegistrationMessageOptions,
  ) => inbox.client.findMessage(inbox.address, target, opts),
}))

import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  deriveBootstrapKey,
  deriveBootstrapScalar,
  registrationGateWitness,
  type RegistrationPending,
  type RegistrationRailDeps,
} from "@obsidion/front-core"
import {
  bootstrapKeyProof,
  type FindRegistrationMessageOptions,
  type RegistrationMessage,
  type RegistrationMessageTarget,
} from "@obsidion/sdk"
import { toBytes, toHex, type Hex } from "viem"
import { fakeReads } from "../../../support/fakeReads"

const L1_CHAIN_ID = 11155111
const ROLLUP_VERSION = 3
const HEAD = 9_000n
/** How far below the head a scan that is given no first block looks. */
const REACH = 1_000n
/** The first L1 block of the rollup's first deployment. */
const DEPLOYED_AT = 7_000n
const PORTAL = `0x${"99".repeat(20)}`
const INBOX = `0x${"2a".repeat(20)}`
const NAME_PORTAL = `0x${"44".repeat(20)}`
const OXIDE_ACCOUNT = `0x${"a1".repeat(20)}` as const
const NAME_HASH: Hex = `0x${"ab".repeat(31)}cd`
/** The L2 address every NamePortal message of the profile names. */
const NAME_PORTAL_RECIPIENT = AztecAddress.fromNumberUnsafe(0x7ec)
const SECRET = new Fr(0xb00751n)

/** A message an Inbox holds: what its leaf commits to, and what a scan that finds it answers. */
interface Sent {
  inbox: string
  block: bigint
  namePortal: string
  recipient: string
  bootstrap: string
  nameHash: string
  rollupVersion: number
  l1ChainId: number
  found: RegistrationMessage
}

/** The NamePortal's message that the wallet's key holds its name, which the rollup has imported. */
const MESSAGE: Sent = {
  inbox: INBOX,
  block: HEAD - 10n,
  namePortal: NAME_PORTAL,
  recipient: NAME_PORTAL_RECIPIENT.toString(),
  bootstrap: deriveBootstrapKey(SECRET).address,
  nameHash: NAME_HASH,
  rollupVersion: ROLLUP_VERSION,
  l1ChainId: L1_CHAIN_ID,
  found: { leafIndex: 9n, messageHash: new Fr(0x5151n), status: "ready" },
}

const same = (a: unknown, b: string) => String(a).toLowerCase() === b.toLowerCase()

/** The L1 the gate reads: the profile's portal, and the messages `sent` to Inboxes. */
function fakeL1(sent: Sent[]) {
  const portal: Record<string, unknown> = {
    ROLLUP_VERSION: BigInt(ROLLUP_VERSION),
    ROLLUP: `0x${"2b".repeat(20)}`,
    INBOX,
  }
  return {
    getChainId: async () => L1_CHAIN_ID,
    getBlockNumber: async () => HEAD,
    async readContract({ address, functionName }: { address: string; functionName: string }) {
      if (!same(address, PORTAL) || !(functionName in portal))
        throw new Error(`no ${functionName} at ${address}`)
      return portal[functionName]
    },
    /** The newest message for `target` in the Inbox at `inbox`, from `fromBlock` up. */
    findMessage(
      inbox: string,
      target: RegistrationMessageTarget,
      { fromBlock = HEAD - REACH }: FindRegistrationMessageOptions,
    ) {
      return sent
        .filter(
          (message) =>
            same(message.inbox, inbox) &&
            message.block >= fromBlock &&
            same(target.namePortal, message.namePortal) &&
            same(target.fpc, message.recipient) &&
            same(target.bootstrap, message.bootstrap) &&
            same(toHex(target.nameHash), message.nameHash) &&
            target.rollupVersion === message.rollupVersion &&
            target.l1ChainId === message.l1ChainId,
        )
        .sort((a, b) => Number(b.found.leafIndex - a.found.leafIndex))[0]?.found
    },
  }
}

/** The gate's deps for a wallet whose name is registered, over an L1 that holds `sent`. */
function depsOver(sent: Sent[]) {
  const l1 = fakeL1(sent)
  return {
    wallet: {
      node: {},
      getNodeIdentity: async () => ({ l1ChainId: L1_CHAIN_ID, rollupVersion: ROLLUP_VERSION }),
    },
    page: {
      config: { l1ChainId: L1_CHAIN_ID, oxideProfile: { portal: PORTAL } },
      chain: fakeReads({
        l1Client: () => l1,
        oxideEnv: async () => ({
          tuple: { namePortal: NAME_PORTAL },
          env: { namePortalRecipient: NAME_PORTAL_RECIPIENT.toString() },
        }),
        manifestDeployments: async () => [
          {
            bridges: [
              {
                tuple: {
                  rollupVersion: String(ROLLUP_VERSION),
                  portal: PORTAL,
                  deployedAtBlock: DEPLOYED_AT.toString(),
                },
              },
            ],
          },
        ],
      }),
    },
    identity: { account: OXIDE_ACCOUNT, nameHash: NAME_HASH, generations: [] },
  } as unknown as RegistrationRailDeps
}

const gateOver = (sent: Sent[]) => registrationGateWitness(depsOver(sent), { secretKey: SECRET })

describe("the registration gate's witness", () => {
  it.each([
    ["sent a few blocks ago", MESSAGE.block],
    ["as old as the rollup's first deployment", DEPLOYED_AT],
  ])(
    "is the NamePortal's message to the profile's recipient, %s, and a proof of the bootstrap key",
    async (_, block) => {
      expect(await gateOver([{ ...MESSAGE, block }])).toEqual({
        gate: {
          kind: "registration",
          nameHash: toBytes(NAME_HASH),
          ...bootstrapKeyProof(deriveBootstrapScalar(SECRET)),
          leafIndex: new Fr(MESSAGE.found.leafIndex),
        },
      })
    },
  )

  it.each<[string, Sent, RegistrationPending]>([
    [
      "for the NamePortal's message while the Inbox holds one about another key only",
      { ...MESSAGE, bootstrap: deriveBootstrapKey(new Fr(0xb00752n)).address },
      { pending: "message" },
    ],
    [
      "for the rollup to import the message, which it names",
      { ...MESSAGE, found: { ...MESSAGE.found, status: "pending" } },
      { pending: "import", messageHash: MESSAGE.found.messageHash },
    ],
  ])("waits %s", async (_, sent, waits) => {
    expect(await gateOver([sent])).toEqual(waits)
  })
})
