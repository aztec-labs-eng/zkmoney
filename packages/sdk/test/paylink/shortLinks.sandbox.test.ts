/**
 * Short links end to end: a sponsored create announces the paylink's locator log in the same batch
 * as its deposit, a wallet holding only the 16-byte seed finds the link on chain and spends it, the
 * creator's master-secret scan still finds the escrow, a self-paid create announces in its own tx,
 * and a payload signed by any other key never opens a link.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { buildClaimSponsorPayload } from "../../src/feePaymentMethod/index.js"
import {
  PaylinkService,
  type PaylinkInitParams,
  type PaylinkParams,
} from "../../src/services/paylink/PaylinkService.js"
import {
  findLinkPayloads,
  type LinkKey,
  linkAnnounceInteraction,
  LinkKind,
  randomLinkKey,
} from "../../src/services/paylink/link/linkLocator.js"
import { encodePaylinkInline } from "../../src/services/paylink/link/paylinkInlineCodec.js"
import { scanPaylinkEscrows } from "../../src/services/paylink/escrow/paylinkRecovery.js"
import { resolveShortPaylink } from "../../src/services/paylink/link/shortPaylink.js"
import { epochDay } from "../../src/index.js"
import { TIMEOUT, getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
import {
  setupPaylinkVouchers,
  type PaylinkVoucherFixture,
} from "../utils/claimFpc/paylinkVoucherFixture.js"

const L1_RECIPIENT = EthAddress.fromString("0x3333333333333333333333333333333333333333")
const PAYLINK_AMOUNT = 10n ** 18n

describe("short links (e2e)", () => {
  let v: PaylinkVoucherFixture
  let sandbox: PaylinkVoucherFixture["sandbox"]
  const masterSecret = Fr.random()
  let params: PaylinkParams

  /** The creator's own sponsored announce, as the wallet sends it for a request link. */
  async function announce(kind: LinkKind, key: LinkKey, bytes: Uint8Array) {
    const user = v.creator.getAddress()
    const innerCalls = (
      await (
        await linkAnnounceInteraction(sandbox.wallet, sandbox.contractService, kind, key, bytes)
      ).request()
    ).calls
    const payload = await buildClaimSponsorPayload({
      fpcAddress: v.fpc.fpcAddress,
      fpcArtifact: v.fpc.fpcArtifact,
      railId: v.registeredRail.railId,
      policy: v.registeredRail.policy,
      user,
      innerCalls,
      classWitnesses: [],
    })
    return sandbox.wallet.sendTx(payload, {
      from: NO_FROM,
      sendMessagesAs: user,
      additionalScopes: [user],
    })
  }

  beforeAll(async () => {
    v = await setupPaylinkVouchers({ funds: PAYLINK_AMOUNT * 4n, vouchers: 1 })
    sandbox = v.sandbox
    // The fullest create batch: account auth, deposit, announce, voucher, publish_da.
    params = await v.createLink({ amount: PAYLINK_AMOUNT, voucher: true, masterSecret })
  }, TIMEOUT * 2)

  it(
    "lets a wallet holding only the seed find the link and spend it",
    async () => {
      expect(params.seed).toHaveLength(16)
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        params.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))
      expect(resolved!.terms).toBeDefined()
      // A note other than the one the create deposited is refused.
      await expect(
        v.paylinkService.sync_note({ ...resolved!, terms: Fr.random() }),
      ).rejects.toMatchObject({ code: "paylink.termsMismatch" })

      const holder = await v.linkHolder()
      expect(await v.voucherUses(holder, resolved!)).toBe(1)
      const exit = await v.exitLink(holder, resolved!, L1_RECIPIENT)
      // The wallet records the burn's figures from the spent note.
      expect(exit.amount).toBe(PAYLINK_AMOUNT)
    },
    TIMEOUT,
  )

  it(
    "finds the creator's escrow from the master secret",
    async () => {
      const day = epochDay(Math.floor(Date.now() / 1000))
      const hits = await scanPaylinkEscrows({
        node: sandbox.node,
        artifact: await getHardcodedArtifact(DEFAULT_CONTRACTS.paylinkDirect),
        flavor: DEFAULT_CONTRACTS.paylinkDirect,
        masterSecret,
        fromDay: day - 1,
        toDay: day + 1,
      })
      const hit = hits.find((h) => h.keys.secretKey.equals(params.secret))
      expect(hit?.keys.link?.seed).toEqual(params.seed)
    },
    TIMEOUT,
  )

  it(
    "announces a self-paid create in its own tx",
    async () => {
      const payer = sandbox.accounts[0]!
      await sandbox.wallet.setAccounts([payer])
      const service = new PaylinkService(
        sandbox.wallet,
        payer,
        sandbox.tokenService,
        sandbox.contractService,
        sandbox.teeSigner,
      )
      const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
      const created = await service.createPaylinkContract(
        {
          amount: PAYLINK_AMOUNT,
          hash: 0n,
          token: sandbox.tokenContract.address,
          window: { fromClaimable: 0n, untilClaimable: until, refundableUntil: 0n },
          masterSecret: Fr.random(),
        } as PaylinkInitParams,
        DEFAULT_CONTRACTS.paylinkDirect,
        {
          resolveSpendMetadata: sandbox.resolveSpendMetadata,
          resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
        },
      )
      await waitForPaylinkDepositMined(sandbox.node, created)
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        created.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(created))
    },
    TIMEOUT,
  )

  it(
    "publishes a request under a fresh key, and drops a payload any other key signed",
    async () => {
      const key = randomLinkKey()
      const read = async () =>
        (
          await findLinkPayloads(sandbox.node, sandbox.contractService, LinkKind.Request, key.seed)
        ).map((f) => new TextDecoder().decode(f.bytes))
      await announce(LinkKind.Request, key, new TextEncoder().encode("a synthetic request packet"))
      expect(await read()).toEqual(["a synthetic request packet"])

      // A link holder can announce under the tag, but cannot sign as the link's key.
      const forger = { secretKey: randomLinkKey().secretKey, seed: key.seed }
      await announce(LinkKind.Request, forger, new TextEncoder().encode("another payload"))
      expect(await read()).toEqual(["a synthetic request packet"])

      // Nor can one redirect a paylink.
      await announce(
        LinkKind.Paylink,
        { secretKey: randomLinkKey().secretKey, seed: params.seed! },
        new TextEncoder().encode("another escrow"),
      )
      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        params.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))
    },
    TIMEOUT,
  )
})
