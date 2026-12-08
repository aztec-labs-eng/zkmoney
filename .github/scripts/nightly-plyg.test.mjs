import assert from "node:assert/strict"
import { test } from "node:test"
import { decide, summary } from "./nightly-plyg.mjs"

const PORTAL = "0xfd541e05A185aa3c340561083875399d58F29896"
const OXIDE_SHA = "8b653072654335bcd97e9341c3c000072637c2c6"
const MAIN_SHA = "9e352f3df3c7405c6703b1d76572c467dc68a415"

const entry = (overrides = {}) => ({
  deploymentId: "dep-5bc06a0c",
  gitSha: OXIDE_SHA,
  bridges: [
    { key: "dai", portal: PORTAL },
    { key: "susds", portal: "0xF699d5394f5d864146dbF9D17880d7AF67132D94" },
  ],
  ...overrides,
})

const served = {
  current: "0.2.0",
  versions: {
    "0.2.0": {
      gitSha: MAIN_SHA,
      oxide: { portal: PORTAL.toLowerCase(), expectedGitSha: OXIDE_SHA },
    },
  },
}

const run = ({ current = entry(), profile = served, mainSha = MAIN_SHA, manual = false }) =>
  decide({ current, profile, mainSha, manual })

test("deploys the DAI Portal when Oxide or main moved, or on a manual run", () => {
  const cases = [
    { name: "nothing moved", input: {}, deploy: false },
    { name: "manual run, nothing moved", input: { manual: true }, deploy: true },
    { name: "main moved", input: { mainSha: "f".repeat(40) }, deploy: true },
    {
      name: "Oxide revised its entry",
      input: { current: entry({ gitSha: "a".repeat(40) }) },
      deploy: true,
    },
    {
      name: "Oxide moved the DAI Portal",
      input: { current: entry({ bridges: [{ key: "dai", portal: "0x" + "1".repeat(40) }] }) },
      deploy: true,
    },
    { name: "first deploy", input: { profile: null }, deploy: true },
  ]
  for (const { name, input, deploy } of cases) {
    const decision = run(input)
    assert.equal(decision.deploy, deploy, name)
    assert.equal(decision.oxide.portal, (input.current ?? entry()).bridges[0].portal, name)
  }
})

test("the summary flags a vendor pin behind the Oxide commit the nightly runs", () => {
  const decision = run({ current: entry({ gitSha: "a".repeat(40) }) })
  assert.match(
    summary(decision, OXIDE_SHA),
    /\| vendor\/oxide \| 8b65307265 \(Oxide runs aaaaaaaaaa\) \|/,
  )
  assert.match(summary(run({}), OXIDE_SHA), /\| vendor\/oxide \| 8b65307265 \|/)
})
