/**
 * A sponsored paylink create asks for the passkey as soon as the intent it signs is known, and sets
 * up the escrow behind the prompt. Real compiled artifacts; the wallet's PXE and node are stubs.
 */
import { describe, expect, it } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { loadContractArtifact } from "@aztec-labs/stdlib/abi"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { NoirCompiledContract } from "@aztec-labs/stdlib/noir"
import { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { PaylinkService } from "../../../src/services/paylink/PaylinkService.js"

const target = (path: string) =>
  loadContractArtifact(
    JSON.parse(
      readFileSync(resolve(__dirname, "../../../../contracts/src/artifacts/target", path), "utf-8"),
    ) as NoirCompiledContract,
  )
const PAYLINK = target("paylink_direct/paylink_direct-PaylinkDirect.json")
const TOKEN = target("oxide_token_contract/oxide_token_contract-OxideToken.json")

/** A create whose escrow registration fails, recording what ran and the prompt it opened. */
async function createUntilRegistration() {
  const steps: string[] = []
  const prompts: AbortSignal[] = []
  const user = await AztecAddress.random()
  const tokenAddress = await AztecAddress.random()
  const wallet = {
    getChainInfo: async () => ({ chainId: new Fr(1n), version: new Fr(1n) }),
    getNodeIdentity: async () => ({ l1ChainId: 1, rollupVersion: 1 }),
    pxe: {
      getContractInstance: async () => undefined,
      getContractArtifact: async () => undefined,
      registerContractClass: async () => {
        steps.push("register")
        throw new Error("registration failed")
      },
    },
    node: {
      findLeavesIndexes: async (_: unknown, __: unknown, leaves: unknown[]) =>
        leaves.map(() => undefined),
    },
  }
  const account = Object.assign(Object.create(ObsidionAccount.prototype), {
    getAddress: () => user,
    getAuthProvider: () => ({
      createAuthWit: (_: unknown, opts: { signal?: AbortSignal }) => {
        steps.push("passkey")
        prompts.push(opts.signal!)
        return new Promise(() => {})
      },
    }),
  })
  const service = new PaylinkService(
    wallet as never,
    account,
    {
      tokenAddress,
      getTokenContract: async () => Contract.at(tokenAddress, TOKEN, wallet as never),
    } as never,
    {
      getArtifactForContract: async () => PAYLINK,
      getKnownClassIds: async () => [],
      getConfiguredClassId: () => undefined,
    } as never,
  )
  const created = service.createSponsoredPaylink(
    {
      amount: 5n,
      token: tokenAddress,
      window: { fromClaimable: 10n, untilClaimable: 100_000n, refundableUntil: 50n },
      masterSecret: Fr.random(),
    },
    {} as never,
    { onPrepared: () => void steps.push("prepared") },
  )
  return { created, steps, prompts }
}

describe("createSponsoredPaylink", () => {
  it("hands over the link, then asks for the passkey before it registers the escrow", async () => {
    const { created, steps } = await createUntilRegistration()
    await expect(created).rejects.toThrow("registration failed")
    expect(steps).toEqual(["prepared", "passkey", "register"])
  })

  it("withdraws the passkey prompt when the setup behind it fails", async () => {
    const { created, prompts } = await createUntilRegistration()
    await expect(created).rejects.toThrow("registration failed")
    expect(prompts[0]?.aborted).toBe(true)
  })
})
