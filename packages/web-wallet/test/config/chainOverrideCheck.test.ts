// @vitest-environment node
import { describe, expect, it } from "vitest"
import { chainsToProbe, checkChainOverrides } from "../../src/config/chainOverrideCheck"

const BASE = { chainId: 8453, name: "Base" }
const OP = { chainId: 10, name: "OP Mainnet" }
const CHAINS = [BASE, OP]

/** A probe that answers by URL with a chain id, or fails with the error. */
const probe = (answers: Record<string, number | Error>) => async (url: string) => {
  const answer = answers[url]
  if (answer === undefined) throw new Error(`unexpected: ${url}`)
  if (answer instanceof Error) throw answer
  return answer
}

describe("chainsToProbe", () => {
  it("takes a typed URL that is not the saved one; an empty or unchanged one is left alone", () => {
    expect(
      chainsToProbe(
        CHAINS,
        { 8453: " https://base.example ", 10: "https://op.example" },
        { 10: "https://op.example" },
      ),
    ).toEqual([{ chain: BASE, url: "https://base.example" }])
    expect(chainsToProbe(CHAINS, { 8453: "", 10: "  " }, { 8453: "https://base.example" })).toEqual(
      [],
    )
  })
})

describe("checkChainOverrides", () => {
  it("every URL answering for its chain lets the save go on", async () => {
    const probes = chainsToProbe(CHAINS, { 8453: "https://base.example", 10: "https://op.example" })
    const answers = probe({ "https://base.example": 8453, "https://op.example": 10 })
    await expect(checkChainOverrides(probes, answers)).resolves.toEqual([])
  })

  it("reports a URL for another chain and one that does not answer, in field order", async () => {
    const probes = chainsToProbe(CHAINS, { 8453: "https://op.example", 10: "https://down.example" })
    const failures = await checkChainOverrides(
      probes,
      probe({ "https://op.example": 10, "https://down.example": new Error("fetch failed") }),
    )
    expect(failures).toEqual([
      { chain: BASE, reason: "wrongChain", found: 10 },
      {
        chain: OP,
        reason: "unreachable",
        failure: { code: "config.unreachable", detail: "fetch failed" },
      },
    ])
  })
})
