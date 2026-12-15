import { describe, expect, it } from "vitest"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { ContractInstanceWithAddress } from "@aztec-labs/stdlib/contract"
import { VaultClient, type VaultClientDeps } from "../src/vaultClient"

const addr = (n: bigint) => AztecAddress.fromStringUnsafe(`0x${n.toString(16).padStart(64, "0")}`)
const big = (a: AztecAddress) => a.toField().toBigInt()
const NOW = addr(100n)
const OLD = addr(200n)

/** A client whose Vault addresses are `controller * 10 + index`, held on a fake node. */
function clientWith(held: ReadonlySet<bigint>, controller = NOW) {
  const looked: string[] = []
  const deps = {
    wallet: {
      node: {
        getContract: async (a: AztecAddress) => {
          looked.push(a.toString())
          return held.has(big(a)) ? ({ address: a } as ContractInstanceWithAddress) : undefined
        },
      },
    },
    controller,
  } as unknown as VaultClientDeps
  class Fake extends VaultClient {
    override async instanceAt(index: number, by: AztecAddress = controller) {
      return { address: addr(big(by) * 10n + BigInt(index)) } as ContractInstanceWithAddress
    }
  }
  return { client: new Fake(deps), looked }
}

describe("finding Vaults on a new device", () => {
  it("lists the Vaults from index 0 and stops at the first index with none", async () => {
    const { client } = clientWith(new Set([1000n, 1001n, 1003n]))
    const found = await client.findVaults()
    expect(found.map((v) => v.index)).toEqual([0, 1])
  })

  it("finds a Vault built for an earlier address of the account", async () => {
    const { client } = clientWith(new Set([2000n, 2001n]))
    expect(await client.findVaults([NOW])).toEqual([])
    const found = await client.findVaults([NOW, OLD])
    expect(found.map((v) => big(v.address))).toEqual([2000n, 2001n])
  })

  it("never scans past its limit", async () => {
    const { client, looked } = clientWith(
      new Set(Array.from({ length: 50 }, (_, i) => 1000n + BigInt(i))),
    )
    expect(await client.findVaults([NOW], 3)).toHaveLength(3)
    expect(looked).toHaveLength(3)
  })

  it("puts a new Vault one past the last found", async () => {
    const { client } = clientWith(new Set([1000n, 1001n]))
    expect(await client.nextIndex()).toBe(2)
    expect(await clientWith(new Set()).client.nextIndex()).toBe(0)
  })
})
