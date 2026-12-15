/**
 * Harness of `card-e2e.ts` for the long-running local stack of the Card System (`e2e/src/stack.ts` in the
 * zkmoney-card repository). It reads `GET /stack/info` of the control route and builds the wallet side from it:
 * a wallet on the node of the stack, a funded test account, the local test enclave and the Oxide token.
 *
 *   AZTEC_NODE_URL     Must equal `nodeUrl` of the stack (default stack: http://127.0.0.1:23080).
 *   CARD_STACK_URL     Control route of the stack (default http://127.0.0.1:23190).
 *   CARD_E2E_TOKENS    Whole tokens that the stack sends to the user (default 100).
 *
 * It is for a local test network only: the enclave key in `/stack/info` is not a secret.
 */
import { getInitialTestAccountsData } from "@aztec-labs/accounts/testing"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { deriveKeys } from "@aztec-labs/stdlib/keys"
import type { Contract } from "@aztec-labs/aztec.js/contracts"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import { SignatureBudget } from "@oxide/tee-enclave/signature_budget.js"
import { PortalLink } from "@oxide/oxide-lib-tee/types.js"
import type { OxideTokenImmutables } from "@oxide/oxide-lib/token_immutables.js"
import type { Harness } from "./card-e2e.js"

type StackInfo = {
  nodeUrl: string
  token: string
  immutables: {
    portal: string
    teeRegistry: string
    name: string
    symbol: string
    decimals: number
    maxNoteAmount: string
  }
  enclave: {
    privateKey: string
    l1Portal: string
    l2Token: string
    teeRegistry: string
    leafIndex: string
  }
  config: { settlerAccount: string }
}

const log = (line: string) => console.log(`[card-e2e-harness] ${line}`)

export async function open(): Promise<Harness> {
  const control = process.env.CARD_STACK_URL ?? "http://127.0.0.1:23190"
  const info = (await (await fetch(`${control}/stack/info`)).json()) as StackInfo
  // The wallet reads the node URL from AZTEC_NODE_URL when `@obsidion/core` loads, and `card-e2e.ts` loads it
  // before this module. So the run must start with AZTEC_NODE_URL set to `nodeUrl` of the stack.
  if (process.env.AZTEC_NODE_URL !== info.nodeUrl)
    throw new Error(`Set AZTEC_NODE_URL=${info.nodeUrl} before the run.`)
  process.env.VITEST_POOL_ID = `card-${Date.now()}`

  const { setupTest } = await import("../test/utils/helper.js")
  const { shareTokenImmutables } = await import("../test/utils/oxide/sandboxTokenImmutables.js")
  const { LocalEnclave } = await import("../test/utils/tee/local_enclave.js")
  const { TokenService, DEFAULT_CONTRACTS } = await import("../src/index.js")

  const immutables: OxideTokenImmutables = {
    portal: EthAddress.fromString(info.immutables.portal),
    teeRegistry: EthAddress.fromString(info.immutables.teeRegistry),
    name: info.immutables.name,
    symbol: info.immutables.symbol,
    decimals: info.immutables.decimals,
    maxNoteAmount: BigInt(info.immutables.maxNoteAmount),
  }
  const token = AztecAddress.fromStringUnsafe(info.token)
  shareTokenImmutables(token, async () => immutables)

  const setup = await setupTest({ proverEnabled: false } as never)
  const { wallet, contractService } = setup
  const account = setup.accounts[0]!
  const accountData = (await getInitialTestAccountsData())[0]!
  await contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, token)

  // The enclave of the stack: its key, bound to the portal of the stack, with its registration leaf.
  const signer = new LocalTeeSigner(
    Buffer32.fromString(info.enclave.privateKey),
    PortalLink.from({
      l1Portal: EthAddress.fromString(info.enclave.l1Portal),
      l2Token: AztecAddress.fromStringUnsafe(info.enclave.l2Token),
      teeRegistry: EthAddress.fromString(info.enclave.teeRegistry),
    }),
    SignatureBudget.create(),
  )
  const teeSigner = new LocalEnclave(signer, BigInt(info.enclave.leafIndex))

  const resolveSpendMetadata: SpendMetadataResolver = async (nullified) => {
    if (!nullified.owner.equals(account.getAddress()))
      throw new Error(`No test account data for nullified note owner ${nullified.owner}`)
    return buildSpendMetadata({
      secret: accountData.secret,
      salt: accountData.salt,
      signingKey: accountData.signingKey,
      initializerless: accountData.type === "schnorr_initializerless",
      creationTxHash: nullified.creationTxHash,
    })
  }
  const resolveDepositSpendMetadata = async (recipient: AztecAddress) => {
    if (!recipient.equals(account.getAddress()))
      throw new Error(`No test account data for deposit claim recipient ${recipient}`)
    return {
      ownerAddressPreimage: account.getCompleteAddress(),
      masterNullifierHidingKey: (await deriveKeys(accountData.secret))
        .masterNullifierHidingSecretKey,
    }
  }

  const tokenService = await TokenService.create(wallet, account, token, teeSigner)

  // The Settler sends to the user, so the user must scan for it. The card core registers the Settler account
  // as a sender with `registerProgram`.
  const tokens = BigInt(process.env.CARD_E2E_TOKENS ?? "100")
  const amount = tokens * 10n ** BigInt(immutables.decimals)
  await wallet.registerSender(AztecAddress.fromStringUnsafe(info.config.settlerAccount))
  // The PXE runs with autoSync off. A read sees a new block only after `advance()`.
  await wallet.advance()
  const have = await tokenService.getBalance(account).catch(() => 0n)
  if (have < amount) {
    log(`funding ${account.getAddress()} with ${amount} base units`)
    const fundResponse = await fetch(`${control}/stack/fund`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ address: account.getAddress().toString(), amount: amount.toString() }),
    })
    // A failure can mean that an earlier run of this stack already sent the funds, so wait for the balance.
    if (!fundResponse.ok)
      log(`funding refused: ${fundResponse.status} ${(await fundResponse.text()).slice(0, 200)}`)
  }

  const end = Date.now() + 300_000
  for (;;) {
    await wallet.advance()
    const balance = await tokenService.getBalance(account).catch((error) => {
      log(`balance read failed: ${String(error).slice(0, 300)}`)
      return 0n
    })
    if (balance >= amount) break
    if (Date.now() > end) throw new Error("Timed out while waiting for the funded balance.")
    await new Promise((resolve) => setTimeout(resolve, 3000))
  }
  log("user funded")

  return {
    wallet,
    // A test account has no `makeSpendMetadataResolver`: the card core needs it for the user's notes.
    account: {
      getAddress: () => account.getAddress(),
      makeSpendMetadataResolver: async () => resolveSpendMetadata,
    },
    msk: accountData.secret,
    teeSigner,
    tokenContract: () => tokenService.getTokenContract() as Promise<Contract>,
    sendToken: async (to, value) => {
      const sent = await tokenService.sendToken(to, value.toString(), {
        useRawAmount: true,
        userAccount: account,
        resolveSpendMetadata,
        resolveDepositSpendMetadata,
      })
      await sent.txPromise
      return { txHash: await sent.txHash }
    },
    stop: async () => {
      await wallet.stop?.()
    },
  }
}
