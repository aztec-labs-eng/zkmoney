import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { test } from "node:test"

const CLI = fileURLToPath(new URL("../../dist/oxide/profileHoldingsCli.js", import.meta.url))
const DAI = "0x6B175474E89094C44Da98b954EedeAC495271d0F"
const SUSDS = "0xa3931d71877C0E7a3148CB7Eb4463524FEc27fbD"
const DAI_PORTAL = "0x1E6142c98D83c8D14b09668d90583E940A646458"
const SUSDS_PORTAL = "0x2E6142c98D83c8D14b09668d90583E940A646458"
const VAULT = "fea-vault-unworded"

const bridge = (key, token, portal, byte) => ({
  key,
  bridgeId: `brg-${key}-v6`,
  token,
  underlying: token,
  portal,
  l2Token: `0x${byte.repeat(32)}`,
})

const manifest = {
  schemaVersion: "5",
  deployments: [
    {
      label: "v6.0.0",
      gitSha: "c92f24e54e11222d5255e653d673851122cbbf04",
      deployedAt: "2026-10-13T20:24:20.754Z",
      updatedAt: "2026-10-14T20:24:20.754Z",
      chainId: "1",
      rollupVersion: "2934756905",
      enclaveUrl: "https://enclave.example/rpc",
      feeToken: DAI,
      bridges: [bridge("dai", DAI, DAI_PORTAL, "a1"), bridge("susds", SUSDS, SUSDS_PORTAL, "b2")],
      features: {
        "fea-multistep-v6": {
          project: "multistep",
          bridges: {},
          contracts: {
            multiStepExecutor: `0x${"e7".repeat(20)}`,
            erc4626Adapter: `0x${"a1".repeat(20)}`,
            portalDepositAdapter: `0x${"a2".repeat(20)}`,
            skyConverterAdapter: `0x${"a3".repeat(20)}`,
          },
        },
        [VAULT]: {
          project: "position",
          bridges: { main: "brg-dai-v6", position: "brg-susds-v6" },
          contracts: {},
          variables: { conversion: "DaiUsds" },
        },
      },
    },
  ],
}

const check = (profile) =>
  spawnSync(process.execPath, [CLI], {
    input: JSON.stringify({ manifest, portal: DAI_PORTAL, ...profile }),
    encoding: "utf8",
  })

test("the publish check refuses a profile that lists a holding with no words", () => {
  const cases = [
    [{ holdings: [VAULT], holdingCopy: {} }, 1, `holding ${VAULT} has no words in holdingCopy\n`],
    [{ holdings: [VAULT], holdingCopy: { [VAULT]: {} } }, 0, ""],
  ]
  for (const [profile, status, stderr] of cases) {
    const result = check(profile)
    assert.equal(result.stderr, stderr, JSON.stringify(profile))
    assert.equal(result.status, status, JSON.stringify(profile))
  }
})
