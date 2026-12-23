// The parity test of `packages/mobile/transfer-check/src/requests.rs`. The wallet reads the posts in
// the fixture here, and `check_tests.rs` reads the same ones there. After a change to how a request
// is sealed or encoded, write the fixture again and see which side no longer reads it:
//   UPDATE_REQUESTS=1 pnpm exec vitest run test/transferCheckRequests.test.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { GrumpkinScalar } from "@aztec-labs/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { CompleteAddress } from "@aztec-labs/stdlib/contract"
import { computeAddressSecret, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import {
  decodeRequestMessage,
  encodeRequestMessage,
  encodeSplit,
  readSplit,
  splitShareRequestId,
  type RequestMessage,
  type Split,
} from "@obsidion/front-core/headless"
import {
  AccountMessages,
  answerPost,
  bundledLinkLocator,
  bundledNoticeboard,
  classOnlyAddresses,
  classSiloedTags,
  DEFAULT_CONTRACTS,
  linkKeyFromSecret,
  LinkKind,
  linkRecordPayloads,
  linkSecret,
  linkTag,
  readAnswers,
  sealLinkPayload,
  type ContractClasses,
  type NoticeboardPost,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"

const FIXTURE = fileURLToPath(
  new URL("../../mobile/transfer-check/src/requests.fixture.json", import.meta.url),
)
const TOKEN = `0x${"12".repeat(32)}`
const NETWORK = `0x${"ab".repeat(20)}`

interface Fixture {
  recipient: string
  addressSecret: string
  boards: string[]
  networkId: string
  token: string
  contact: string
  /** Bob, whom the account asked for request 9. */
  payer: string
  locators: string[]
  /** The account's own tag, and the ids of its two shares: of the split on chain, and of the other. */
  splitTag: string
  shares: [string, string]
  posts: { block: number; tag: string; fields: string[] }[]
}

type Node = ConstructorParameters<typeof AccountMessages>[0]["node"]

/** A node that serves `posts`, each under its siloed tag. */
const nodeOf = (posts: Fixture["posts"]) =>
  ({
    getPrivateLogsByTags: async ({ tags }: { tags: unknown[] }) =>
      tags.map((tag) =>
        posts
          .filter((post) => post.tag === String(tag))
          .map(({ block, fields }) => ({
            logData: fields.map((field) => Fr.fromHexString(field)),
            blockNumber: block,
            txHash: block,
            blockTimestamp: BigInt(block),
            txIndexWithinBlock: 0,
            logIndexWithinTx: 0,
          })),
      ),
  } as unknown as Node)

async function newAccount() {
  const secret = Fr.random()
  const complete = await CompleteAddress.fromSecretKeyAndPartialAddress(secret, Fr.random())
  const preaddress = await complete.getPreaddress()
  const viewingKey = deriveMasterIncomingViewingSecretKey(secret)
  return {
    getAddress: () => complete.address,
    getEncryptionSecret: () => computeAddressSecret(preaddress, viewingKey),
  }
}

const request = (id: number, requesterTag: string, amount: bigint, note?: string) =>
  ({
    type: "request",
    request: {
      requestId: `0x${id.toString(16).padStart(64, "0")}`,
      requesterTag,
      amountAtomic: amount,
      networkId: NETWORK,
      tokenDecimals: 6,
      tokenAddress: TOKEN,
      ...(note && { note }),
    },
  } satisfies RequestMessage)

/** The request a payer reports on, twice. */
const REPORTED = `0x${"0".repeat(63)}4`

/** Ann's request to nobody the account knows of, and the account's to Bob. */
const ASKED = `0x${"0".repeat(63)}9`

const SPLIT_KEY = linkKeyFromSecret(new Uint8Array(32).fill(1))
/** The split no record is on chain for. */
const OTHER_KEY = linkKeyFromSecret(new Uint8Array(32).fill(2))
const SPLIT_TAG = "me"

/** Ann's split of a bill, whose share 1 is the account's. Sixteen shares take more than one log. */
const split = (requester: string, amountAtomic: bigint): Split => ({
  createdAt: 1_700_000_000_000,
  note: "Cabin",
  // Not the token's own decimals, which the check must not take from a sender.
  token: { address: TOKEN, decimals: 18, symbol: "USDC" },
  requester: { tag: "ann", address: requester },
  mineAtomic: 0n,
  shares: Array.from({ length: 16 }, (_, i) => ({
    payer: i === 1 ? { tag: SPLIT_TAG } : { name: `Someone with a longer name ${i}` },
    amountAtomic,
    state: "owed",
  })),
  cancelled: false,
})

/**
 * Ann's first message, posted again at the end by someone who copied it, and four of hers under the
 * pair's tags: a decline of a request that is not hers, a request, and two split shares, of which
 * only the first split is on chain, in two versions. A stranger's request, two reports on a request
 * link, each by another pay method, and Bob's decline, also posted twice.
 */
async function sealed(): Promise<Fixture> {
  const [me, ann, stranger, bob] = await Promise.all([1, 2, 3, 4].map(newAccount))
  const posts: Fixture["posts"] = []
  const post = async (
    { tag, payload }: NoticeboardPost,
    [classes, contract]: [ContractClasses, Parameters<typeof classSiloedTags>[1]] = [
      bundledNoticeboard,
      DEFAULT_CONTRACTS.noticeboard,
    ],
  ) => {
    const block = 20 + posts.length
    for (const siloed of await classSiloedTags(classes, contract, tag))
      posts.push({
        block,
        tag: String(siloed),
        fields: [siloed.value, ...payload].map(String),
      })
  }
  const send = async (from: typeof me, message: RequestMessage, history: AztecAddress[]) => {
    const messages = new AccountMessages({
      account: from,
      masterSecret: Fr.random(),
      node: nodeOf(posts),
      contractService: bundledNoticeboard,
    })
    await post(await messages.postFor(me.getAddress(), encodeRequestMessage(message), history))
  }
  const known = [me.getAddress()]
  await send(ann, request(1, "ann", 5_000_000n), [])
  await send(ann, { type: "declined", requestId: ASKED }, known)
  await send(ann, request(2, "ann", 12_345_678n, "Dinner"), known)
  await send(stranger, request(3, "ann", 1_000_000n), [])
  for (const method of [2, 1])
    await post(await answerPost(REPORTED, encodeRequestMessage({ type: "paidAnotherWay", method })))
  await send(ann, { type: "splitShare", splitSeed: SPLIT_KEY.seed, share: 1 }, known)
  await send(ann, { type: "splitShare", splitSeed: OTHER_KEY.seed, share: 0 }, known)
  const splitTag = await linkTag(await linkSecret(LinkKind.Split, SPLIT_KEY.seed))
  for (const [version, amount] of [
    [2, 7_250_000n],
    [1, 1_000_000n],
  ] as const)
    for (const part of linkRecordPayloads({
      version,
      bytes: encodeSplit(split(ann.getAddress().toString(), amount)),
    }))
      await post({ tag: splitTag, payload: sealLinkPayload(LinkKind.Split, SPLIT_KEY, part) }, [
        bundledLinkLocator,
        DEFAULT_CONTRACTS.linkLocator,
      ])
  await send(bob, { type: "declined", requestId: ASKED }, [])
  for (const copied of [posts[0]!, posts.at(-1)!])
    posts.push({ ...copied, block: 20 + posts.length })
  return {
    recipient: me.getAddress().toString(),
    addressSecret: (await me.getEncryptionSecret()).toString(),
    boards: (await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)).map(
      String,
    ),
    networkId: NETWORK,
    token: TOKEN,
    contact: ann.getAddress().toString(),
    payer: bob.getAddress().toString(),
    locators: (await classOnlyAddresses(bundledLinkLocator, DEFAULT_CONTRACTS.linkLocator)).map(
      String,
    ),
    splitTag: SPLIT_TAG,
    shares: [splitShareRequestId(SPLIT_KEY.seed, 1), splitShareRequestId(OTHER_KEY.seed, 0)],
    posts,
  }
}

describe("the posts the native check reads", () => {
  it("open in the wallet as the requests check_tests.rs expects", async () => {
    if (process.env.UPDATE_REQUESTS || !existsSync(FIXTURE))
      writeFileSync(FIXTURE, `${JSON.stringify(await sealed(), null, 2)}\n`)
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture
    const ann = AztecAddress.fromStringUnsafe(fixture.contact)

    const read = await new AccountMessages({
      account: {
        getAddress: () => AztecAddress.fromStringUnsafe(fixture.recipient),
        getEncryptionSecret: async () => GrumpkinScalar.fromHexString(fixture.addressSecret),
      },
      masterSecret: Fr.random(),
      node: nodeOf(fixture.posts),
      contractService: bundledNoticeboard,
    }).received([ann])

    const from = (address: string) =>
      read
        .filter((message) => message.from.toString() === address)
        .map(({ bytes }) => decodeRequestMessage(bytes))
    expect(from(fixture.contact)).toMatchObject([
      request(1, "ann", 5_000_000n),
      request(1, "ann", 5_000_000n),
      { type: "declined", requestId: ASKED },
      request(2, "ann", 12_345_678n, "Dinner"),
      { type: "splitShare", splitSeed: SPLIT_KEY.seed, share: 1 },
      { type: "splitShare", splitSeed: OTHER_KEY.seed, share: 0 },
    ])
    expect(from(fixture.payer)).toEqual([
      { type: "declined", requestId: ASKED },
      { type: "declined", requestId: ASKED },
    ])
    const splitAt = ({ seed }: typeof SPLIT_KEY) =>
      readSplit(nodeOf(fixture.posts), bundledLinkLocator, seed)
    expect(await splitAt(SPLIT_KEY)).toEqual({ version: 2, ...split(fixture.contact, 7_250_000n) })
    expect(await splitAt(OTHER_KEY)).toBeNull()
    expect(fixture.shares).toEqual([
      splitShareRequestId(SPLIT_KEY.seed, 1),
      splitShareRequestId(OTHER_KEY.seed, 0),
    ])
    const [reports] = await readAnswers(nodeOf(fixture.posts), bundledNoticeboard, [REPORTED])
    expect(reports!.map(({ bytes }) => decodeRequestMessage(bytes))).toEqual([
      { type: "paidAnotherWay", method: 2 },
      { type: "paidAnotherWay", method: 1 },
    ])
    expect(
      (await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)).map(String),
    ).toEqual(fixture.boards)
    expect(
      (await classOnlyAddresses(bundledLinkLocator, DEFAULT_CONTRACTS.linkLocator)).map(String),
    ).toEqual(fixture.locators)
  })
})
