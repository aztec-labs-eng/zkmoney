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
  type RequestMessage,
} from "@obsidion/front-core/headless"
import {
  AccountMessages,
  answerPost,
  bundledNoticeboard,
  classOnlyAddresses,
  classSiloedTags,
  DEFAULT_CONTRACTS,
  readAnswers,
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

/** The split share a payer reports on, twice. */
const SHARE = `0x${"0".repeat(63)}4`

/**
 * Ann's first message, two of hers under the pair's tags, a stranger's first message, then two
 * reports on a split share, each by another pay method.
 */
async function sealed(): Promise<Fixture> {
  const [me, ann, stranger] = [await newAccount(), await newAccount(), await newAccount()]
  const posts: Fixture["posts"] = []
  const post = async ({ tag, payload }: NoticeboardPost) => {
    const block = 20 + posts.length
    for (const siloed of await classSiloedTags(
      bundledNoticeboard,
      DEFAULT_CONTRACTS.noticeboard,
      tag,
    ))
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
  await send(ann, { type: "declined", requestId: `0x${"0".repeat(63)}9` }, known)
  await send(ann, request(2, "ann", 12_345_678n, "Dinner"), known)
  await send(stranger, request(3, "ann", 1_000_000n), [])
  for (const method of [2, 1])
    await post(await answerPost(SHARE, encodeRequestMessage({ type: "paidAnotherWay", method })))
  return {
    recipient: me.getAddress().toString(),
    addressSecret: (await me.getEncryptionSecret()).toString(),
    boards: (await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)).map(
      String,
    ),
    networkId: NETWORK,
    token: TOKEN,
    contact: ann.getAddress().toString(),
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

    const fromAnn = read.filter(({ from }) => from.equals(ann))
    expect(read).toHaveLength(4)
    expect(fromAnn.map(({ bytes }) => decodeRequestMessage(bytes))).toMatchObject([
      request(1, "ann", 5_000_000n),
      { type: "declined" },
      request(2, "ann", 12_345_678n, "Dinner"),
    ])
    const [reports] = await readAnswers(nodeOf(fixture.posts), bundledNoticeboard, [SHARE])
    expect(reports!.map(({ bytes }) => decodeRequestMessage(bytes))).toEqual([
      { type: "paidAnotherWay", method: 2 },
      { type: "paidAnotherWay", method: 1 },
    ])
    expect(
      (await classOnlyAddresses(bundledNoticeboard, DEFAULT_CONTRACTS.noticeboard)).map(String),
    ).toEqual(fixture.boards)
  })
})
