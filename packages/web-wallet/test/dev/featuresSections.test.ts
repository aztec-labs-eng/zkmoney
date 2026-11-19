import { expect, it } from "vitest"
import { WalletError } from "@obsidion/core/errors"
import {
  assembleFeaturesDocument,
  routeIssues,
  splitFeaturesDocument,
} from "../../src/dev/featuresSections"

const envelope = { schemaVersion: "1", profileId: "staging-v6", network: "sandbox" }

it("splits into chains then registry features then unknown ids, and assembles back", () => {
  const document = {
    ...envelope,
    chains: [{ chainId: 10, name: "Optimism", rpcUrl: "https://op.example" }],
    features: { fromNewerBuild: { on: true } },
  }
  const split = splitFeaturesDocument(document, ["across"])

  expect(split.envelope).toEqual(envelope)
  expect(split.sections.map(({ key, text }) => [key, text !== ""])).toEqual([
    ["chains", true],
    ["features.across", false],
    ["features.fromNewerBuild", true],
  ])
  expect(assembleFeaturesDocument(split)).toEqual(document)
})

it("reads an empty section as not set", () => {
  const split = splitFeaturesDocument({ ...envelope, features: {} }, ["across"])
  const sections = split.sections.map((section) => ({ ...section, text: "  " }))

  expect(assembleFeaturesDocument({ ...split, sections })).toEqual({ ...envelope, features: {} })
})

it("names the section whose JSON does not parse", () => {
  const split = splitFeaturesDocument({ ...envelope, features: {} }, ["across"])
  const sections = split.sections.map((section) =>
    section.key === "features.across" ? { ...section, text: "{ oops" } : section,
  )

  let thrown: unknown
  try {
    assembleFeaturesDocument({ ...split, sections })
  } catch (error) {
    thrown = error
  }
  expect(thrown).toBeInstanceOf(WalletError)
  expect((thrown as WalletError).code).toBe("config.invalid")
  expect((thrown as WalletError).data?.section).toBe("features.across")
})

it("routes issues to the section their path points at", () => {
  const keys = ["chains", "features.across"]
  const issues = [
    "chains.0.chainId: lists the L1 chain 1",
    "features.across.chains.1.rpcUrl: must be https",
    "features.gone: unknown feature",
    "expiresAt: expiresAt must be after publishedAt",
    "features document is for a on b; this build expects c on d",
  ]

  expect(routeIssues(issues, keys)).toEqual({
    sections: { "chains": [issues[0]], "features.across": [issues[1]] },
    document: [issues[2], issues[3], issues[4]],
  })
})
