// @vitest-environment node
/** What a Savings move's own L1 transactions show everyone. */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { deploymentHoldings, pinnedOxideDeployment } from "@obsidion/core/oxide"
import { hideOwnAccount, memoryStore, service } from "@obsidion/front-core/headless"
import type { Address, Hex } from "viem"
import { mainnet } from "viem/chains"
import { describe, expect, it } from "vitest"
import prod from "../../../../front-core/test/fixtures/oxideReleases.v6-prod.json"
import { movesPorts } from "../../../src/flows/savings/movesSession"

const ACCOUNT = `0x${"ac".repeat(20)}` as Address
const FEE_JAR = `0x${"fe".repeat(20)}` as Address
const CONNECTED = `0x${"c0".repeat(20)}` as Address
const PORTAL = prod.deployments[0]!.bridges[0]!.portal as Address
const TX = `0x${"11".repeat(32)}` as Hex

const ready = <T>(value: T) =>
  service("fake", { from: [], retry: "manual" }, async () => value as never)
const empty = () => memoryStore({ records: [], loaded: true, failed: false }).readonly

/** A session whose L1 sends go out as `viaHelperPage` says, and all that its L1 front is handed. */
function sessionOf(viaHelperPage: boolean) {
  const handed: unknown[] = []
  const channel = (target: Address) => ({
    target,
    sendTransaction: async (to: Address, data: Hex) => {
      handed.push({ to, data })
      return TX
    },
    waitForReceipt: async () => true,
  })
  const l1 = hideOwnAccount(
    {
      viaHelperPage: () => viaHelperPage,
      walletChannel: async () => channel(CONNECTED),
      helperPageChannel: (params) => {
        handed.push(params.destination, params.display)
        return channel(params.destination)
      },
      helperPageTransfer: async () => TX,
    },
    async () => ACCOUNT,
  )
  const secret = new Fr(7n)
  const session = {
    wallet: ready({}),
    account: ready({ getAddress: () => "0xacc", getCompleteAddress: () => "0xacc" }),
    token: ready({}),
    contractService: ready({}),
    balances: empty(),
    moves: { view: empty() },
    sighted: memoryStore(false).readonly,
    auth: {
      getSecretKey: async () => secret,
      sessionKeys: async () => ({ secretKey: secret, authProvider: {} }),
    },
    page: {
      config: { l1Chain: mainnet, l1ChainId: 1, l1RpcUrl: "http://localhost:1", network: "test" },
      platform: { l1 },
      chain: {
        l1Client: () => ({ readContract: async () => ACCOUNT }),
        holdings: {
          read: async () =>
            deploymentHoldings(pinnedOxideDeployment(prod, { portal: PORTAL }).deployment),
        },
        oxideTuple: {
          read: async () => ({ portal: PORTAL, accountFactory: PORTAL, feeJar: FEE_JAR }),
        },
      },
    },
  }
  return { session: session as unknown as Parameters<typeof movesPorts>[0], handed }
}

/** Releases a move over `session`; resolves to the address the release tips. */
async function releaseTip(session: Parameters<typeof movesPorts>[0]) {
  const { account } = await movesPorts(session).ready()
  expect(account.recoveryAccount).toBe(ACCOUNT)
  let tipped: Address | undefined
  await account.sendRelease(async (tipRecipient) => {
    tipped = tipRecipient
    return { to: PORTAL, data: tipRecipient }
  })
  return tipped
}

describe("a Savings move's own release", () => {
  it("tips the fee jar on desktop, and shows the user's account nowhere", async () => {
    const { session, handed } = sessionOf(true)
    expect(await releaseTip(session)).toBe(FEE_JAR)
    expect(JSON.stringify(handed)).toContain(FEE_JAR)
    expect(JSON.stringify(handed)).not.toContain(ACCOUNT.slice(2))
  })

  it("tips the connected wallet in a browser", async () => {
    expect(await releaseTip(sessionOf(false).session)).toBe(CONNECTED)
  })
})

it.each([
  ["the helper page", true],
  ["the connected wallet", false],
])("sends a move's recovery, which names the user's account, over %s", async (_, viaHelperPage) => {
  const { account } = await movesPorts(sessionOf(viaHelperPage).session).ready()
  await expect(account.recovery.send({ to: PORTAL, data: ACCOUNT }, CONNECTED)).resolves.toBe(TX)
})
