// @vitest-environment node
/** The NameClaim gate's witness ties the claim the domain owner signed to one L2 account. */
import { describe, expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { NameClaimResponse } from "@obsidion/core/types"
import { nameClaimNonce, type NameClaimWitness, type ObsidionAccount } from "@obsidion/sdk"
import { toHex, type Hex } from "viem"
import { namehash } from "viem/ens"
import { nameClaimWitness } from "../../../src/engine/registration/registrationAdapters"
import type { RegistrationPage } from "../../../src/engine/registration/registrationFacts"
import { signNameClaim } from "../../../src/oxide/nameClaimNonce"

const SECRET = new Fr(0x5eedn)
const USER = AztecAddress.fromNumberUnsafe(0xacc1)
const OTHER_USER = AztecAddress.fromNumberUnsafe(0xacc2)
const OXIDE_ACCOUNT: Hex = `0x${"a1".repeat(19)}a2`
const NAME_HASH: Hex = `0x${"33".repeat(31)}34`
const DEADLINE = 4102444800n
/** The r and s of the domain owner's signature, which a recovery byte follows. */
const R_S = `${"11".repeat(32)}${"22".repeat(32)}`

/** An account service that signs over the nonce it is asked for. */
const accountService = {
  signDomain: async ({ nonce }: { nonce: Hex }): Promise<NameClaimResponse> => ({
    signature: `0x${R_S}1b`,
    nonce: BigInt(nonce).toString(),
    deadline: DEADLINE.toString(),
    hold: { deadline: DEADLINE.toString() },
  }),
}

/** The claim of `nameHash` the wallet asks for `user`, as it saves it under the tag "taga". */
async function claimFor(user: AztecAddress, nameHash = NAME_HASH) {
  const { signature, nonce, deadline } = await signNameClaim(
    accountService,
    SECRET,
    user.toString(),
    { nameHash, userAddress: OXIDE_ACCOUNT },
  )
  return { handle: "taga", nameHash, signature, nonce, deadline }
}

const keysOf = (user: AztecAddress) => ({
  account: { getAddress: () => user } as unknown as ObsidionAccount,
  secretKey: SECRET,
})

/** A page whose deployment registers names under `ensDomain`; with none, its tuple cannot be read. */
const pageOf = (ensDomain?: string) =>
  ({
    chain: {
      oxideTuple: {
        read: async () => {
          if (!ensDomain) throw new Error("the tuple is unread")
          return { ensDomain }
        },
      },
    },
  } as unknown as Pick<RegistrationPage, "chain">)

const bytesOf = ({ nameHash, account, deadline, claimSig }: NameClaimWitness) => ({
  nameHash: toHex(nameHash),
  account: toHex(account),
  deadline: toHex(deadline),
  claimSig: toHex(claimSig),
})

describe("nameClaimWitness", () => {
  it("carries the claim as the gate reads it, and the r that gives its nonce for the account", async () => {
    const claim = await claimFor(USER)

    // The claim names its node, so neither a stale tag nor the tuple is read.
    const witness = await nameClaimWitness(
      keysOf(USER),
      { ...claim, handle: "stale" },
      OXIDE_ACCOUNT,
      pageOf(),
    )

    expect(bytesOf(witness!)).toEqual({
      nameHash: NAME_HASH,
      account: OXIDE_ACCOUNT,
      deadline: toHex(DEADLINE, { size: 32 }),
      claimSig: `0x${R_S}`,
    })
    expect(BigInt(toHex(await nameClaimNonce(USER, witness!.r)))).toBe(BigInt(claim.nonce))
  })

  it("is none for a claim whose nonce the wallet made for another account", async () => {
    const claim = await claimFor(OTHER_USER)

    expect(await nameClaimWitness(keysOf(USER), claim, OXIDE_ACCOUNT, pageOf())).toBeUndefined()
  })

  it("names the node by the tag under the deployment's domain when the claim saved none", async () => {
    const node = namehash("taga.zk.money")
    const { nameHash: _unsaved, ...claim } = await claimFor(USER, node)

    const witness = await nameClaimWitness(keysOf(USER), claim, OXIDE_ACCOUNT, pageOf("zk.money"))

    expect(toHex(witness!.nameHash)).toBe(node)
  })
})
