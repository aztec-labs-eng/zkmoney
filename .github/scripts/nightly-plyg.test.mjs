import assert from "node:assert/strict"
import { test } from "node:test"
import { decide, summary } from "./nightly-plyg.mjs"

const PORTAL = "0xfd541e05A185aa3c340561083875399d58F29896"
const CLAIM_FPC = "0x0a5f4c297d20b7571b8c82430121d7b55dae095f76961e6ad24595788564667c"
const OXIDE_SHA = "8b653072654335bcd97e9341c3c000072637c2c6"
const MAIN_SHA = "9e352f3df3c7405c6703b1d76572c467dc68a415"

const entry = (overrides = {}) => ({
  deploymentId: "dep-5bc06a0c",
  gitSha: OXIDE_SHA,
  ensDomain: "oxidedev.eth",
  accountFactory: "0x9704e100d59aa1dbd62886abaa3837815249e07c",
  bridges: [
    { key: "dai", portal: PORTAL, fpcBeneficiary: CLAIM_FPC },
    { key: "susds", portal: "0xF699d5394f5d864146dbF9D17880d7AF67132D94" },
  ],
  ...overrides,
})

const served = (overrides = {}) => ({
  current: "0.2.0",
  versions: {
    "0.2.0": {
      gitSha: MAIN_SHA,
      oxide: { portal: PORTAL.toLowerCase(), expectedGitSha: OXIDE_SHA },
      ...overrides,
    },
  },
})

const run = ({
  current = entry(),
  others = [],
  profile = served(),
  mainSha = MAIN_SHA,
  daily = false,
}) => decide({ current, releases: { deployments: [current, ...others] }, profile, mainSha, daily })

test("deploys when Oxide or main moved, and refuses an Oxide entry the deploy cannot use", () => {
  const cases = [
    { name: "nothing moved", input: {}, deploy: false, blocked: null },
    {
      name: "only main moved, between dailies",
      input: { mainSha: "f".repeat(40) },
      deploy: false,
      blocked: null,
    },
    {
      name: "only main moved, daily",
      input: { mainSha: "f".repeat(40), daily: true },
      deploy: true,
      blocked: null,
    },
    {
      name: "Oxide revised its entry",
      input: { current: entry({ gitSha: "a".repeat(40) }) },
      deploy: true,
      blocked: null,
    },
    { name: "first deploy", input: { profile: null }, deploy: true, blocked: null },
    {
      name: "new Oxide entry without ensDomain",
      input: {
        current: entry({ deploymentId: "dep-11112222", gitSha: "c".repeat(40), ensDomain: "" }),
      },
      deploy: false,
      blocked: /dep-11112222 has no ensDomain/,
    },
    {
      name: "ClaimFPC already bound to another factory",
      input: {
        current: entry({ gitSha: "a".repeat(40) }),
        others: [
          {
            deploymentId: "dep-mig-v6-1",
            accountFactory: "0x0648",
            bridges: [{ fpcBeneficiary: CLAIM_FPC }],
          },
        ],
      },
      deploy: false,
      blocked: /reuses ClaimFPC .* of dep-mig-v6-1/,
    },
    {
      name: "ClaimFPC shared with an entry on the same factory",
      input: {
        current: entry({ gitSha: "a".repeat(40) }),
        others: [
          {
            deploymentId: "dep-older",
            accountFactory: entry().accountFactory,
            bridges: [{ fpcBeneficiary: CLAIM_FPC }],
          },
        ],
      },
      deploy: true,
      blocked: null,
    },
  ]
  for (const { name, input, deploy, blocked } of cases) {
    const decision = run(input)
    assert.equal(decision.deploy, deploy, name)
    if (blocked) assert.match(decision.blocked, blocked, name)
    else assert.equal(decision.blocked ?? null, null, name)
    if (deploy) assert.equal(decision.oxide.portal, PORTAL, name)
  }
})

test("tries each set of inputs once: main moving between dailies does not retry an Oxide change", () => {
  const revised = entry({ gitSha: "a".repeat(40) })
  const first = run({ current: revised })
  assert.equal(run({ current: revised, mainSha: "f".repeat(40) }).key, first.key)
  assert.notEqual(run({ current: revised, daily: true }).key, first.key)
  assert.notEqual(run({ current: entry({ gitSha: "b".repeat(40) }) }).key, first.key)
  // Oxide writes ensDomain without a new gitSha; the fix must unblock the next run.
  const next = { deploymentId: "dep-1", gitSha: "c".repeat(40) }
  const blocked = run({ current: entry({ ...next, ensDomain: "" }) })
  assert.ok(blocked.blocked && blocked.key)
  assert.notEqual(run({ current: entry(next) }).key, blocked.key)
})

test("the summary flags a vendor pin behind the Oxide commit the nightly runs", () => {
  const decision = run({ current: entry({ gitSha: "a".repeat(40) }) })
  assert.match(
    summary(decision, OXIDE_SHA),
    /\| vendor\/oxide \| 8b65307265 \(Oxide runs aaaaaaaaaa\) \|/,
  )
  assert.match(summary(run({}), OXIDE_SHA), /\| vendor\/oxide \| 8b65307265 \|/)
})
