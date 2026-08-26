import { describe, expect, it } from "vitest"
import { Network } from "@obsidion/core/constants"
import { predictAccountAddressLocally } from "@oxide/l1-contracts"
import {
  FactoryCodeMissingError,
  selectFactoryForDeploy,
  type FactoryChainReader,
} from "../src/mainnetFactory.js"

/**
 * A configured ClaimFPC's `factory_address` is immutable and is what that instance verifies every
 * NameClaim signature against, so it is the tier's real factory whatever the resolver produced.
 * These cover the decision; the graph wiring that feeds it is covered by the sandbox deploy.
 */

const CANDIDATE = "0x4cdcb56943088919e881f8d00a6db9083ef3b788"
const BOUND = "0x9999999999999999999999999999999999999999"
const IMPLEMENTATION = "0x1111111111111111111111111111111111111111"
const CLAIM_FPC = "0xabc123"

function reader(overrides: Partial<FactoryChainReader> = {}): FactoryChainReader {
  return {
    getChainId: async () => 1,
    getCode: async () => "0x6001" as `0x${string}`,
    readContract: async ({ functionName, address, args }) =>
      functionName === "implementation"
        ? (IMPLEMENTATION as `0x${string}`)
        : predictAccountAddressLocally(address, args![0]),
    ...overrides,
  }
}

function select(
  opts: Partial<Parameters<typeof selectFactoryForDeploy>[0]> & { announce?: (m: string) => void },
) {
  return selectFactoryForDeploy({
    boundFactory: null,
    candidate: undefined,
    claimFpcAddress: CLAIM_FPC,
    client: reader(),
    network: Network.MAINNET,
    announce: () => {},
    ...opts,
  })
}

describe("selectFactoryForDeploy", () => {
  it("adopts the bound factory over the resolver's — the torn-run recovery", async () => {
    // Run A created BOUND and configured ClaimFPC, then died before the profile was written.
    // Run B's resolver still sees the old CANDIDATE. The chain wins.
    await expect(select({ boundFactory: BOUND, candidate: CANDIDATE })).resolves.toBe(BOUND)
  })

  it("adopts even when the resolver deferred entirely", async () => {
    await expect(select({ boundFactory: BOUND, candidate: undefined })).resolves.toBe(BOUND)
  })

  it("announces the divergence, naming both addresses and the cost of moving it", async () => {
    const lines: string[] = []
    await select({ boundFactory: BOUND, candidate: CANDIDATE, announce: (m) => lines.push(m) })
    expect(lines.join("\n")).toMatch(BOUND)
    expect(lines.join("\n")).toMatch(CANDIDATE)
    expect(lines.join("\n")).toMatch(/FPCFunderDAI/)
  })

  it("says so explicitly when the run resolved nothing of its own", async () => {
    const lines: string[] = []
    await select({ boundFactory: BOUND, announce: (m) => lines.push(m) })
    expect(lines.join("\n")).toMatch(/resolved none/)
  })

  it("stays silent when both agree — nothing diverged", async () => {
    const lines: string[] = []
    await select({ boundFactory: CANDIDATE, candidate: CANDIDATE, announce: (m) => lines.push(m) })
    expect(lines).toEqual([])
  })

  it("takes the candidate when ClaimFPC is not yet configured", async () => {
    await expect(select({ boundFactory: null, candidate: CANDIDATE })).resolves.toBe(CANDIDATE)
  })

  it("fails naming the flag when neither side has one", async () => {
    await expect(select({ boundFactory: null, candidate: undefined })).rejects.toThrow(
      /not configured and no usable factory.*new_factory/s,
    )
  })

  it("VALIDATES what it adopts — configure never checked it", async () => {
    // ClaimFPC's `configure` accepts its config without validating the factory, so a configured
    // instance can name an address that is malformed, zero, or holds no code.
    await expect(
      select({ boundFactory: BOUND, client: reader({ getCode: async () => undefined }) }),
    ).rejects.toBeInstanceOf(FactoryCodeMissingError)

    await expect(
      select({ boundFactory: BOUND, client: reader({ getChainId: async () => 31337 }) }),
    ).rejects.toThrow(/serves chain 31337/)

    await expect(select({ boundFactory: `0x${"0".repeat(40)}` })).rejects.toThrow(/zero address/)
    await expect(select({ boundFactory: "0x1234" })).rejects.toThrow(/20-byte/)
  })

  it("does not let a validation failure fall through to the candidate", async () => {
    // Adoption is authoritative: if the bound factory is unusable the run must stop, not quietly
    // configure a second ClaimFPC's worth of drift against a different address.
    await expect(
      select({
        boundFactory: BOUND,
        candidate: CANDIDATE,
        client: reader({ getCode: async () => undefined }),
      }),
    ).rejects.toBeInstanceOf(FactoryCodeMissingError)
  })
})
