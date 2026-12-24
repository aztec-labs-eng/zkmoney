import { describe, expect, it, vi } from "vitest"
import type { Address, PublicClient, StateOverride } from "viem"
import { findBalanceOfSlot, mappingSlot } from "../../../src/oxide/holdings/balanceSlot.js"

/** A token whose `balanceOf` mapping lives at `slot`, answering only through the state override. */
function tokenWithBalanceSlot(slot: bigint | undefined) {
  return {
    readContract: vi.fn(
      async ({
        args,
        stateOverride,
      }: {
        args: readonly [Address]
        stateOverride?: StateOverride
      }) => {
        if (slot === undefined) return 0n
        const wanted = mappingSlot(args[0], slot)
        const hit = stateOverride?.[0]?.stateDiff?.find((entry) => entry.slot === wanted)
        return hit ? BigInt(hit.value) : 0n
      },
    ),
  } as unknown as Pick<PublicClient, "readContract">
}

describe("findBalanceOfSlot", () => {
  it("finds OpenZeppelin's slot 0 (the sandbox MintableToken) in one call", async () => {
    const client = tokenWithBalanceSlot(0n)
    await expect(
      findBalanceOfSlot(client, "0x000000000000000000000000000000000000da1a"),
    ).resolves.toBe(0n)
    expect(client.readContract).toHaveBeenCalledTimes(1)
  })

  it("finds mainnet DAI's slot 2", async () => {
    await expect(
      findBalanceOfSlot(tokenWithBalanceSlot(2n), "0x6b175474e89094c44da98b954eedeac495271d0f"),
    ).resolves.toBe(2n)
  })

  it("refuses a token whose balance is not a mapping in the probed slots", async () => {
    await expect(
      findBalanceOfSlot(
        tokenWithBalanceSlot(undefined),
        "0x000000000000000000000000000000000000da1a",
      ),
    ).rejects.toThrow(/state override/)
  })

  it("derives the slot the way Solidity does: keccak256(abi.encode(key, slot))", () => {
    expect(mappingSlot("0x000000000000000000000000000000000000b0b0", 2n)).toBe(
      "0x979613238220eb169bce36f2bc75edd95d03fb71f401bf9f649ef4e1a31403a1",
    )
  })
})
