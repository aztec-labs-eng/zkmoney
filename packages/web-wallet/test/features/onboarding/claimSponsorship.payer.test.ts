// @vitest-environment node
/**
 * Which account pays for a sponsored batch when an account of the wallet holds the rail's allowance
 * note, and what the batch does while the note cannot be read.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@obsidion/sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/sdk")>()),
  // The PXE seam: both ask the fake PXE the wallet carries.
  registerSponsorFpc: async ({ pxe }: FakeWallet, sponsor: ClaimSponsorContext) => {
    pxe.register(sponsor.fpcAddress)
    return sponsor.fpcArtifact
  },
  hasClaimFpcAllowance: async (
    { pxe }: FakeWallet,
    fpc: AztecAddress,
    _artifact: unknown,
    user: AztecAddress,
  ) => pxe.hasAllowance(fpc, user),
}))

import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  claimSponsorContext,
  claimSponsorRail,
  createSubscriptionChecks,
  memoryStore,
  noteSubscribed,
  pageSponsors,
  type ClaimSponsorDeps,
} from "@obsidion/front-core"
import { RAIL_REGISTERED, type ClaimSponsorContext, type ObsidionAccount } from "@obsidion/sdk"
import { claimFpcConfig } from "../../support/claimFpcConfig"
import { testQuery } from "../../support/query"

const FPC = AztecAddress.fromNumberUnsafe(0xf9c)

/** The deployment's ClaimFPC. */
const contractService = {
  getContractRecord: async () => ({ address: FPC, meta: { config: claimFpcConfig } }),
  getArtifactForContract: async () => ({ name: "ClaimFPC" }),
}

/** The session's unlocked keys: its own account signs with their provider. */
const SECRET = new Fr(0x5eedn)
const SESSION_PROVIDER = { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] }

function account(address: number, provider: object) {
  const at = AztecAddress.fromNumberUnsafe(address)
  return { getAddress: () => at, getAuthProvider: () => provider } as unknown as ObsidionAccount
}

/** The session's own account. */
const OWN = account(0xacc1, SESSION_PROVIDER)
/** An account of the wallet that another session's passkey signs for: the one a rotation left. */
const PREVIOUS = account(0xacc2, {})

/**
 * The PXE as the allowance read uses it. It answers for a ClaimFPC only once that FPC is
 * registered, and it sees a note once the wallet has advanced to the block that holds it.
 */
function fakePxe() {
  const registered = new Set<string>()
  const onChain = new Set<string>()
  const synced = new Set<string>()
  let interruption: (() => void) | undefined
  const noteOf = (fpc: AztecAddress, user: AztecAddress) => `${fpc.toString()}|${user.toString()}`
  return {
    register: (fpc: AztecAddress) => void registered.add(fpc.toString()),
    /** Lands `holder`'s allowance note in the chain's last block. */
    mint: (holder: ObsidionAccount) => void onChain.add(noteOf(FPC, holder.getAddress())),
    advance: () => onChain.forEach((note) => synced.add(note)),
    /** Runs `during` inside the next allowance read. */
    interruptRead: (during: () => void) => void (interruption = during),
    async hasAllowance(fpc: AztecAddress, user: AztecAddress) {
      if (!registered.has(fpc.toString())) throw new Error("the PXE holds no instance of the FPC")
      const during = interruption
      interruption = undefined
      // The read is in flight by the time it is interrupted.
      await Promise.resolve()
      during?.()
      return synced.has(noteOf(fpc, user))
    },
  }
}

function fakeWallet() {
  const pxe = fakePxe()
  return {
    pxe,
    node: {},
    /** A fresh anchor advances the PXE to the chain head before the read. */
    atAnchor: async <T>(read: () => Promise<T>, opts: { fresh?: boolean } = {}) => {
      if (opts.fresh) pxe.advance()
      return { value: await read(), anchorBlock: 0 }
    },
    /** The session's keys build its own account. */
    createObsidionAccount: async () => OWN,
  }
}
type FakeWallet = ReturnType<typeof fakeWallet>

interface Batch {
  acting: ObsidionAccount
  /** The account the wallet names as the payer: the acting account unless a rotation left one. */
  named?: ObsidionAccount
  holders?: ObsidionAccount[]
  locked?: boolean
}

function setup({ acting, named = acting, holders = [], locked = false }: Batch) {
  const wallet = fakeWallet()
  holders.forEach(wallet.pxe.mint)
  const session = {
    auth: {
      sessionKeys: async () =>
        locked ? undefined : { secretKey: SECRET, authProvider: SESSION_PROVIDER },
    },
    // The page has no chain: a batch that rides a held note reads nothing of L1.
    page: { sponsors: { ...pageSponsors(), accounts: async () => ({ payer: named, acting }) } },
    subscriptionChecks: createSubscriptionChecks(testQuery(), memoryStore(0).readonly),
  }
  const deps = { session, wallet, account: acting, contractService }
  return { deps: deps as unknown as ClaimSponsorDeps, pxe: wallet.pxe }
}

/** Who pays a context's batch, and whether the batch opens the allowance. */
const legs = ({ payer, subscribe }: ClaimSponsorContext) => ({
  payer: payer?.toString(),
  opens: subscribe !== undefined,
})
const paidBy = (payer?: ObsidionAccount) => ({
  payer: payer?.getAddress().toString(),
  opens: false,
})

describe("the payer of a sponsored batch", () => {
  it.each<[string, Batch, ObsidionAccount | undefined]>([
    ["the acting account, on its own note", { acting: OWN, holders: [OWN] }, undefined],
    [
      "the account the wallet names, while it holds the note",
      { acting: OWN, named: PREVIOUS, holders: [PREVIOUS, OWN] },
      PREVIOUS,
    ],
    [
      "the acting account on its own note, once the named account's is gone",
      { acting: OWN, named: PREVIOUS, holders: [OWN] },
      undefined,
    ],
    [
      "another session's account on its own note, while this session is locked",
      { acting: PREVIOUS, holders: [PREVIOUS], locked: true },
      undefined,
    ],
    [
      "the session's own account on its note, for an acting account it does not sign for",
      { acting: PREVIOUS, holders: [OWN] },
      OWN,
    ],
  ])("is %s", async (_, batch, pays) => {
    const { deps } = setup(batch)

    expect(legs(await claimSponsorContext(deps, RAIL_REGISTERED))).toEqual(paidBy(pays))
  })

  it("fails as locked when no account holds the note and the session has no keys to open it", async () => {
    const { deps } = setup({ acting: PREVIOUS, locked: true })

    await expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "account.locked",
    })
  })
})

describe("a note that cannot be read", () => {
  const timeout = () => {
    throw new Error("node timeout")
  }

  it("is still ridden by a session that has read it", async () => {
    const { deps, pxe } = setup({ acting: OWN, holders: [OWN] })
    await claimSponsorContext(deps, RAIL_REGISTERED)
    pxe.interruptRead(timeout)

    expect(legs(await claimSponsorContext(deps, RAIL_REGISTERED))).toEqual(paidBy())
  })

  it("fails the batch instead of opening the allowance, and is read again by the next one", async () => {
    const { deps, pxe } = setup({ acting: OWN, named: PREVIOUS, holders: [PREVIOUS] })
    pxe.interruptRead(timeout)

    await expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "sponsorship.unconfirmed",
    })
    expect(legs(await claimSponsorContext(deps, RAIL_REGISTERED))).toEqual(paidBy(PREVIOUS))
  })

  it("keeps a subscribe that is noted while the read is in flight", async () => {
    const { deps, pxe } = setup({ acting: OWN, named: PREVIOUS })
    const { sponsor } = await claimSponsorRail(deps, RAIL_REGISTERED)
    pxe.interruptRead(() => {
      noteSubscribed(deps, { ...sponsor, payer: PREVIOUS.getAddress() })
      timeout()
    })
    await expect(claimSponsorContext(deps, RAIL_REGISTERED)).rejects.toMatchObject({
      code: "sponsorship.unconfirmed",
    })

    // The chain holds no note of the payer's, so only the noted subscribe can answer.
    expect(legs(await claimSponsorContext(deps, RAIL_REGISTERED))).toEqual(paidBy(PREVIOUS))
  })
})
