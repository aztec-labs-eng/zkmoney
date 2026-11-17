import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { createPace } from "@obsidion/core/cadence"
import { encodeRequestInline, memoryStore } from "@obsidion/front-core"
import { encodeLinkFragment, encodePaylinkInline, LinkKind } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { linkTarget, openedLinks, requestTarget } from "../src/app/links"

const PAYLINK = encodePaylinkInline({
  secret: new Fr(1n),
  paylinkType: "paylinkDirect",
  classId: new Fr(2n),
  chainId: 31337,
  fallbackKeyHash: new Fr(3n),
  rollupVersion: 1,
  escrowTagSecret: Grumpkin.generator,
})
const SEED = new Uint8Array(16).fill(5)
const SHORT = encodeLinkFragment(LinkKind.Paylink, SEED)
const SHORT_REQUEST = encodeLinkFragment(LinkKind.Request, SEED)

describe("linkTarget", () => {
  it.each([
    ["the wallet host's page", `https://wallet.zk.money/link#${PAYLINK}`],
    ["staging's wallet host", `https://wallet.staging.zk.money/link#${PAYLINK}`],
    ["the apex's short page", `https://zk.money/p#${PAYLINK}`],
    ["the legacy claim page", `https://paylink.zk.money/claim#${PAYLINK}`],
    ["a page with attribution", `https://zk.money/p?utm_source=messages#${PAYLINK}`],
  ])("opens a paylink on %s", async (_, url) => {
    expect(await linkTarget(url)).toEqual({ fragment: PAYLINK })
  })

  it.each([
    ["the apex", `https://zk.money/p#${SHORT}`],
    ["the wallet host", `https://wallet.zk.money/link#${SHORT}`],
  ])("looks a short paylink on %s up by its seed", async (_, url) => {
    expect(await linkTarget(url)).toEqual({ seed: SEED })
  })

  it.each([
    ["a fragment cut short", `https://wallet.zk.money/link#${PAYLINK.slice(0, 20)}`],
    ["a page with no fragment", "https://zk.money/p"],
    ["a short request on a paylink's page", `https://zk.money/p#${SHORT_REQUEST}`],
  ])("reads %s as malformed", async (_, url) => {
    expect(await linkTarget(url)).toEqual({ status: "malformed" })
  })

  it.each([
    ["a custom scheme", `zkmoney://p#${PAYLINK}`],
    ["plain http", `http://zk.money/p#${PAYLINK}`],
    ["another domain", `https://zk.money.example.com/p#${PAYLINK}`],
    ["a lookalike domain", `https://notzk.money/p#${PAYLINK}`],
    ["text that is not a URL", `zk.money/p#${PAYLINK}`],
    ["a request", `https://zk.money/r#${SHORT_REQUEST}`],
    ["a payee's pay page", "https://zk.money/pay/ada"],
    ["a connect link", "https://zk.money/connect#AAAA"],
  ])("refuses %s", async (_, url) => {
    expect(await linkTarget(url)).toEqual({ status: "refused" })
  })
})

describe("requestTarget", () => {
  const REQUEST = encodeRequestInline({
    requestId: `0x${"0a".repeat(32)}`,
    requesterTag: "ada",
    amountAtomic: 1n,
    tokenAddress: `0x${"1b".repeat(32)}`,
    networkId: "0xrollup",
  })

  it.each([
    ["a request link", `https://wallet.zk.money/request#${REQUEST}`, { fragment: REQUEST }],
    [
      "a pay page's request",
      `https://zk.money/pay/ada#${REQUEST}`,
      { tag: "ada", fragment: REQUEST },
    ],
    ["a bare pay page", "https://wallet.staging.zk.money/pay/Ada", { tag: "ada" }],
  ])("reads %s", async (_, url, parts) => {
    expect(await requestTarget(url)).toEqual({ parts })
  })

  it("looks a short request link up by its seed", async () => {
    expect(await requestTarget(`https://zk.money/r#${SHORT_REQUEST}`)).toEqual({ seed: SEED })
  })

  it.each([
    ["a paylink", `https://zk.money/p#${PAYLINK}`],
    ["a short paylink", `https://zk.money/p#${SHORT}`],
    ["a custom scheme", `zkmoney://request#${REQUEST}`],
    ["plain http", `http://zk.money/request#${REQUEST}`],
    ["another domain", `https://zk.money.example.com/request#${REQUEST}`],
    ["a pay page with a fragment that is no request", "https://zk.money/pay/ada#AAAA"],
    ["a connect link", "https://zk.money/connect#AAAA"],
    ["text that is not a URL", `zk.money/request#${REQUEST}`],
  ])("reads nothing to pay in %s", async (_, url) => {
    expect(await requestTarget(url)).toBeUndefined()
  })
})

describe("openedLinks", () => {
  it("marks a link pending by whether the account is signed out once the link is read", async () => {
    const links = openedLinks({
      reader: memoryStore(undefined).readonly,
      pace: createPace(),
      now: () => 0,
    })
    let signedOut = true
    const opening = links.open(`https://zk.money/p#${PAYLINK}`, { signedOut: () => signedOut })
    signedOut = false
    await opening
    expect(links.pending.get()).toBeUndefined()
  })

  it("marks a request link pending by whether the account is signed out once it is read", async () => {
    const links = openedLinks({
      reader: memoryStore(undefined).readonly,
      pace: createPace(),
      now: () => 0,
    })
    let signedOut = true
    const opening = links.openRequest("https://zk.money/pay/ada", { signedOut: () => signedOut })
    signedOut = false
    await opening
    expect(links.pending.get()).toBeUndefined()
  })
})
