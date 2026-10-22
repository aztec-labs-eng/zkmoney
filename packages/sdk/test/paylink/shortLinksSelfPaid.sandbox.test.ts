/**
 * Short links on the self-paid create: the account-entrypoint deposit announces the locator log in
 * its own tx, a second wallet resolves the seed and claims through the resolved link, and
 * bring-your-own keys without a seed still create a long link with no announce.
 */
import { beforeAll, describe, expect, it } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { ContractInstanceWithAddress } from "@aztec/aztec.js/contracts"
import { DEFAULT_CONTRACTS } from "@obsidion/contracts"
import { TokenService } from "../../src/services/TokenService.js"
import { PaylinkService, type PaylinkInitParams } from "../../src/services/PaylinkService.js"
import { findLinkPayloads } from "../../src/services/linkLocator/linkLocator.js"
import { encodePaylinkInline } from "../../src/services/paylink/paylinkInlineCodec.js"
import { derivePaylinkKeys } from "../../src/services/paylink/paylinkKeys.js"
import { resolveShortPaylink } from "../../src/services/paylink/shortPaylink.js"
import {
  RECEIVER_ACCOUNT_INDEX,
  SENDER_ACCOUNT_INDEX,
  TIMEOUT,
  getChainTimestamp,
  setupAdditionalPXE,
  waitForPaylinkDepositMined,
} from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox.js"

const AMOUNT = 1_000_000n

describe("short links on the self-paid create (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let paylinkService: PaylinkService
  let receiver: BaseAccount
  let receiverTokenService: TokenService
  let receiverPaylinkService: PaylinkService

  async function create(keys: Pick<PaylinkInitParams, "masterSecret" | "paylinkKeys">) {
    const params = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: 0n,
        token: sandbox.tokenContract.address,
        window: {
          fromClaimable: 0n,
          untilClaimable: BigInt((await getChainTimestamp(sandbox.node)) + 86400),
          refundableUntil: 0n,
        },
        ...keys,
      } as PaylinkInitParams,
      DEFAULT_CONTRACTS.paylinkDirect,
      {
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await waitForPaylinkDepositMined(sandbox.node, params)
    return params
  }

  beforeAll(async () => {
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: SENDER_ACCOUNT_INDEX,
      holderAccountIndex: SENDER_ACCOUNT_INDEX,
      initialFundHuman: "1000",
    })
    const sender = sandbox.accounts[SENDER_ACCOUNT_INDEX]!
    await sandbox.wallet.setAccounts([sender])
    paylinkService = new PaylinkService(
      sandbox.wallet,
      sender,
      sandbox.tokenService,
      sandbox.contractService,
      undefined,
      sandbox.teeSigner,
    )

    const token = sandbox.tokenContract.address
    const receiverSetup = await setupAdditionalPXE(sandbox.node)
    receiver = receiverSetup.accounts[RECEIVER_ACCOUNT_INDEX]!
    receiverTokenService = await TokenService.create(
      receiverSetup.wallet,
      receiver,
      token,
      sandbox.teeSigner,
    )
    await receiverSetup.wallet.pxe.registerContractClass(
      await sandbox.contractService.getArtifactForContract(DEFAULT_CONTRACTS.oxideToken),
    )
    await receiverSetup.wallet.pxe.registerContract(
      (await sandbox.node.getContract(token)) as ContractInstanceWithAddress,
    )
    await receiverSetup.wallet.setAccounts([receiver])
    receiverPaylinkService = new PaylinkService(
      receiverSetup.wallet,
      receiver,
      receiverTokenService,
      sandbox.contractService,
      undefined,
      sandbox.teeSigner,
    )
  }, TIMEOUT * 2)

  it(
    "resolves a self-paid link from its seed and claims through it",
    async () => {
      const params = await create({ masterSecret: Fr.random() })
      expect(params.seed).toHaveLength(16)

      const resolved = await resolveShortPaylink(
        { node: sandbox.node, contractService: sandbox.contractService },
        params.seed!,
      )
      expect(resolved && encodePaylinkInline(resolved)).toBe(encodePaylinkInline(params))

      const before = await receiverTokenService.getBalance(receiver)
      const claim = await receiverPaylinkService.claimPaylink(
        DEFAULT_CONTRACTS.paylinkDirect,
        resolved!,
        {} as never,
      )
      await claim.txPromise
      expect(await receiverTokenService.getBalance(receiver)).toBeGreaterThan(before)
      expect(await receiverPaylinkService.isPaylinkClaimed(resolved!)).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "creates a long link with no announce for keys without a seed",
    async () => {
      const paylinkKeys = await derivePaylinkKeys({
        secretKey: Fr.random(),
        fallbackSecret: Fr.random(),
      })
      const params = await create({ paylinkKeys })
      expect(params.seed).toBeUndefined()
      expect(await findLinkPayloads(sandbox.node, sandbox.contractService, params.secret)).toEqual(
        [],
      )
      expect(await receiverPaylinkService.isPaylinkClaimed(params)).toBe(false)
    },
    TIMEOUT,
  )
})
