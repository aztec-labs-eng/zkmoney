// The wallet's card client against the whole Card System on a local network (see e2e/drive.ts).
// Every step logs PASS or FAIL to WALLET_E2E_LOG. A failed step skips the steps that depend on it.
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createExtendedL1Client } from "@aztec-labs/ethereum/client"
import { Buffer32 } from "@aztec-labs/foundation/buffer"
import { createPXE, getPXEConfig } from "@aztec-labs/pxe/server"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import { LocalTeeSigner } from "@oxide/tee-enclave/signer.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  Network,
  NodeContractServiceStorage,
  WebAuthnAlphaAuthProvider,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
  readOxideTokenImmutables,
  type ObsidionAccount,
} from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { createPublicClient, createWalletClient, http, parseAbi, parseUnits } from "viem"
import { foundry } from "viem/chains"
import { ObsidionWalletTest } from "../../sdk/src/obsidion/ObsidionWalletTest.js"
import { computeStealthRecipientHash } from "../../sdk/src/oxide/token/contentHash.js"
import { waitForSandboxL1ToL2Message } from "../../sdk/src/utils/helper.js"
import { LocalEnclave } from "../../sdk/test/utils/tee/local_enclave.js"
import {
  sandboxTokenImmutables,
  shareTokenImmutables,
} from "../../sdk/test/utils/oxide/sandboxTokenImmutables.js"
import { CardClient, SandboxApi, SoftwarePasskey, type PasskeySigner } from "../src/index.js"

const SCRATCH = "/tmp/claude-1000/s/186878643168/scratchpad"
const LOG = process.env.WALLET_E2E_LOG ?? `${SCRATCH}/wallet_e2e.log`
const stack = JSON.parse(readFileSync(process.env.STACK_JSON ?? `${SCRATCH}/stack.json`, "utf8")) as {
  nodeUrl: string
  l1RpcUrl: string
  token: string
  portal: string
  underlying: string
  registry: string
  pca: string
  unitsPerCent: string
  maxTransferUnits: string
  cardSystemAccount: string
  apiUrl: string
  cosignUrl: string
  rainUrl: string
  rpId: string
  origin: string
  enclave: { privateKey: string; teeRegistry: string; registrationLeafIndex: string }
}

/** Anvil's account at index 3 (the stack's own services use the lower ones). */
const L1_KEY = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6" as const
const RAIN_KEY = "write-key"
const POOL_TOKEN_ARTIFACT =
  process.env.POOL_TOKEN_ARTIFACT ??
  "/data/worktrees/zkmoney-card/c6-record-3/target/pool/oxide_token_contract-OxideToken.json"
/** Each waiting step gives up after this long. */
const WAIT_CAP_MS = 90_000
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

writeFileSync(LOG, `wallet e2e ${new Date().toISOString()}\n`)
const results: { name: string; ok: boolean }[] = []
let failed = false
const log = (line: string) => appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`)

/** A critical step stops the run when it fails. Later steps that do not need it still run. */
async function step<T>(
  name: string,
  fn: () => Promise<T>,
  opts: { critical?: boolean } = {},
): Promise<T | undefined> {
  if (failed) {
    log(`SKIP ${name}`)
    results.push({ name, ok: false })
    return undefined
  }
  const start = Date.now()
  try {
    const out = await fn()
    log(`PASS ${name} (${Math.round((Date.now() - start) / 1000)}s)`)
    results.push({ name, ok: true })
    return out
  } catch (e) {
    const text = e instanceof Error ? `${e.message}\n${e.stack ?? ""}` : String(e)
    log(`FAIL ${name} (${Math.round((Date.now() - start) / 1000)}s): ${text.slice(0, 3000)}`)
    results.push({ name, ok: false })
    if (opts.critical) failed = true
    return undefined
  }
}

async function until<T>(what: string, timeoutMs: number, poll: () => Promise<T | undefined>): Promise<T> {
  const stop = Date.now() + Math.min(timeoutMs, WAIT_CAP_MS)
  let last: unknown
  for (;;) {
    try {
      const v = await poll()
      if (v !== undefined) return v
    } catch (e) {
      last = e
    }
    if (Date.now() > stop) throw new Error(`timed out waiting for ${what}${last ? `: ${String(last)}` : ""}`)
    await sleep(5000)
  }
}

describe("wallet card client on the local network", () => {
  it("runs every step", async () => {
    const pxeDir = `${SCRATCH}/pxe-wallet-e2e-${Date.now()}`
    mkdirSync(pxeDir, { recursive: true })
    const state: {
      wallet?: ObsidionWalletTest
      account?: ObsidionAccount
      accountSecret?: Fr
      tokenContract?: Contract
      card?: CardClient
      decimals?: number
      vault?: Awaited<ReturnType<CardClient["createAndFundVault"]>>
      cardId?: string
      providerCardId?: string
      txnId?: string
    } = {}
    const node = createAztecNodeClient(stack.nodeUrl)
    const unitsPerCent = BigInt(stack.unitsPerCent)
    const rate = (cents: bigint) => cents * unitsPerCent
    const sdkRain = new SandboxApi({ baseUrl: stack.rainUrl, apiKey: RAIN_KEY })
    const rainRead = async (path: string) =>
      (await fetch(`${stack.rainUrl}${path}`, { headers: { authorization: "Bearer read-key" } })).json() as Promise<
        Record<string, unknown>
      >

    await step("create an alpha account with a software passkey", async () => {
      const pxe = await createPXE(
        node,
        Object.assign(getPXEConfig(), { proverEnabled: false, autoSync: false, dataDirectory: pxeDir }),
        { loggers: {} },
      )
      const contractService = (n: typeof node, p: typeof pxe) =>
        new ContractService(new NodeContractServiceStorage(Network.SANDBOX), n, p, Network.SANDBOX, {
          source: "local-ledger",
          oxideEnvProfile: null,
        })
      const l1 = createExtendedL1Client([stack.l1RpcUrl], L1_KEY, foundry)
      shareTokenImmutables(AztecAddress.fromStringUnsafe(stack.token), () =>
        readOxideTokenImmutables(new OxidePortalContract(l1 as never, stack.portal as `0x${string}`)),
      )
      class ProductionWallet extends ObsidionWalletTest {
        protected override getAccountContractName() {
          return DEFAULT_CONTRACTS.obsidionAccountAlpha
        }
      }
      const networkId = (await node.getNodeInfo()).l1ContractAddresses.rollupAddress.toString()
      const wallet = new ProductionWallet(pxe, node, networkId, {
        contractService,
        tokenImmutables: sandboxTokenImmutables,
      })
      await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
      await wallet.pxe.registerContract(await getSponsoredFPCInstance())
      await getSponsoredFeePaymentMethod(wallet.pxe)

      const soft = new SoftwarePasskey(BigInt(`0x${Buffer.from(crypto.getRandomValues(new Uint8Array(31))).toString("hex")}`), stack.rpId, stack.origin)
      const provider = new WebAuthnAlphaAuthProvider(
        Buffer.from(soft.publicKey.x),
        Buffer.from(soft.publicKey.y),
        async (challenge) => {
          const a = await soft.signChallenge(new Uint8Array(challenge))
          return { signature: a.signature, authenticatorData: a.authenticatorData, clientDataJSON: a.clientDataJSON }
        },
      )
      state.accountSecret = Fr.random()
      state.account = await wallet.createObsidionAccount(state.accountSecret, provider)
      state.wallet = wallet
      ;(state as { passkey?: PasskeySigner }).passkey = soft
      log(`account ${state.account.getAddress().toString()}`)
    }, { critical: true })

    await step("register the Oxide token and the pool enclave signer", async () => {
      const wallet = state.wallet!
      await wallet.contractService.setContractAddress(
        DEFAULT_CONTRACTS.oxideToken,
        AztecAddress.fromStringUnsafe(stack.token),
      )
      // The local pool's token is built from the card repo's Oxide pin, so its address follows that artifact. The
      // run registers the token with the pool's artifact. The wallet app uses its own artifact.
      const token = AztecAddress.fromStringUnsafe(stack.token)
      const artifact = loadContractArtifact(JSON.parse(readFileSync(POOL_TOKEN_ARTIFACT, "utf8")))
      await wallet.ensureTokenImmutablesStored(wallet.contractService, token, artifact)
      state.tokenContract = Contract.at(token, artifact, wallet)
      state.decimals = (await sandboxTokenImmutables(token)).decimals
      log(`token decimals ${state.decimals}`)
    }, { critical: true })

    const enclave = () => {
      const link = {
        l1Portal: EthAddress.fromString(stack.portal),
        l2Token: AztecAddress.fromStringUnsafe(stack.token),
        teeRegistry: EthAddress.fromString(stack.enclave.teeRegistry),
      }
      const fresh = LocalTeeSigner.random(link) as unknown as { budget: unknown }
      const signer = new (LocalTeeSigner as unknown as new (...a: unknown[]) => LocalTeeSigner)(
        Buffer32.fromString(stack.enclave.privateKey),
        link,
        fresh.budget,
      )
      return new LocalEnclave(signer, BigInt(stack.enclave.registrationLeafIndex))
    }

    const FUND_TOKENS = 120n
    await step("fund the account through an L1 portal deposit", async () => {
      const wallet = state.wallet!
      const amount = parseUnits(FUND_TOKENS.toString(), state.decimals!)
      const publicClient = createPublicClient({ chain: foundry, transport: http(stack.l1RpcUrl), pollingInterval: 100 })
      const { privateKeyToAccount } = await import("viem/accounts")
      const l1Account = privateKeyToAccount(L1_KEY)
      const walletClient = createWalletClient({ account: l1Account, chain: foundry, transport: http(stack.l1RpcUrl) })
      const erc20 = parseAbi([
        "function mint(address to, uint256 amount)",
        "function approve(address spender, uint256 amount) returns (bool)",
      ])
      const mint = await walletClient.writeContract({ address: stack.underlying as `0x${string}`, abi: erc20, functionName: "mint", args: [l1Account.address, amount] })
      await publicClient.waitForTransactionReceipt({ hash: mint })
      const approve = await walletClient.writeContract({ address: stack.underlying as `0x${string}`, abi: erc20, functionName: "approve", args: [stack.portal as `0x${string}`, amount] })
      await publicClient.waitForTransactionReceipt({ hash: approve })
      const secret = Fr.random()
      const recipientHash = Fr.fromHexString(await computeStealthRecipientHash(secret.toBigInt(), state.account!.getAddress()))
      const portal = new OxidePortalContract(createExtendedL1Client([stack.l1RpcUrl], L1_KEY, foundry) as never, stack.portal as `0x${string}`)
      const { event, receipt } = await portal.deposit(recipientHash, amount, { waitForReceipt: true })
      if (!event || !receipt) throw new Error("no Deposit event")
      log(`deposit message ${event.messageKey.toString()} leaf ${event.leafIndex}`)
      await waitForSandboxL1ToL2Message(node, Fr.fromString(event.messageKey.toString()), {
        timeoutSeconds: 90,
        nodeUrl: stack.nodeUrl,
      })
      await wallet.atAnchor(
        () =>
          state.tokenContract!
            .withWallet(wallet)
            .methods.store_deposit!(new Fr(BigInt(event.leafIndex)), amount, state.account!.getAddress(), secret)
            .simulate({ from: state.account!.getAddress() }),
        { fresh: true },
      )
    }, { critical: true })

    await step("build the card client with the real wallet, account and enclave signer", async () => {
      state.card = new CardClient({
        chain: {
          wallet: state.wallet!,
          account: state.account!,
          tokenContract: state.tokenContract!,
          teeSigner: enclave(),
          program: {
            token: AztecAddress.fromStringUnsafe(stack.token),
            registry: AztecAddress.fromStringUnsafe(stack.registry),
            pca: AztecAddress.fromStringUnsafe(stack.pca),
            unitsPerCent,
            maxTransferUnits: BigInt(stack.maxTransferUnits),
            cardSystemSender: AztecAddress.fromStringUnsafe(stack.cardSystemAccount),
          },
        },
        baseUrl: stack.apiUrl,
        cosignUrl: stack.cosignUrl,
        accountSecret: state.accountSecret!,
        passkey: (state as unknown as { passkey: PasskeySigner }).passkey,
      })
    }, { critical: true })

    await step("bind the card auth key with a passkey assertion", async () => {
      await state.card!.bind()
    }, { critical: true })

    await step("apply with the dev proof and reach approved", async () => {
      const r = await state.card!.apply({ kycProof: "dev-test-proof", phone: "+520000000000", email: "e2e@example.com", disclosuresAccepted: true })
      log(`apply -> ${JSON.stringify(r)}`)
      const status = await until("application approved", 120_000, async () => {
        const s = await state.card!.application()
        return s.status === "approved" || s.status === "finalized" ? s.status : undefined
      })
      log(`application ${status}`)
    }, { critical: true })

    // The Vault keeps a forced-charge buffer of 50.00 while the card was used in the last 3 days.
    const VAULT_TOKENS = 90n
    await step("create and fund the Vault in one transaction", async () => {
      state.vault = await state.card!.createAndFundVault(0, parseUnits(VAULT_TOKENS.toString(), state.decimals!))
      log(`vault ${state.vault.address.toString()} tx ${state.vault.txHash}`)
    }, { critical: true })

    await step("issue the card", async () => {
      const r = await state.card!.issue(state.vault!, state.vault!.txHash)
      state.cardId = r.cardId
      log(`issue -> ${JSON.stringify(r)}`)
      await state.card!.waitForActiveCard(r.cardId, { timeoutMs: WAIT_CAP_MS })
    }, { critical: true })

    await step("add the card with its binding and the co-signature", async () => {
      const r = await state.card!.addCard(state.vault!, state.cardId!)
      log(`add_card_cosigned tx ${r.txHash}`)
    }, { critical: true })

    await step("register the Vault in the wire form", async () => {
      // The Card System checks the controller and the card note, so it needs the add-card block to be synced.
      const r = await until("registration", 10 * 60_000, async () => {
        try {
          return await state.card!.register(state.vault!, false)
        } catch (e) {
          log(`register retry: ${(e as { body?: unknown }).body ? JSON.stringify((e as { body?: unknown }).body) : String(e)}`)
          return undefined
        }
      })
      expect(r.registered).toBe(true)
    }, { critical: true })

    await step("the Vault shows the deposit as available", async () => {
      const want = rate(0n) + BigInt(VAULT_TOKENS) * 100n
      const s = await until("the deposit available", 20 * 60_000, async () => {
        const v = await state.card!.summary(state.vault!)
        log(`summary available=${v.availableCents} pending=${JSON.stringify(v.pendingDeposits)}`)
        return BigInt(v.availableCents) >= want ? v : undefined
      })
      expect(BigInt(s.availableCents)).toBeGreaterThanOrEqual(want)
    }, { critical: true })

    const balanceOf = async (owner: AztecAddress): Promise<bigint> => {
      await state.wallet!.advance()
      const r = await state.tokenContract!.methods.balance_of!(owner).simulate({
        from: state.account!.getAddress(),
        additionalScopes: [state.vault!.address],
      })
      return BigInt((r as { result: { toString(): string } }).result.toString())
    }

    let vaultBefore = 0n
    await step("a sandbox authorization of 20.00 is approved", async () => {
      vaultBefore = await balanceOf(state.vault!.address)
      log(`vault balance before ${vaultBefore}`)
      const cards = (await rainRead("/cards")).cards as { id: string; externalId: string }[]
      state.providerCardId = cards.find((c) => c.externalId === state.cardId)?.id
      if (!state.providerCardId) throw new Error("the fake provider has no card for this card ID")
      const out = (await sdkRain.run({ op: "authorize", cardId: state.providerCardId, amountCents: "2000", mcc: "5812", merchant: "E2E Cafe" })) as Record<string, unknown>
      log(`authorize -> ${JSON.stringify(out)}`)
      state.txnId = String((out.txnId ?? (out.txn as { id?: string } | undefined)?.id) ?? "")
      if (out.approved === false || out.status === "declined") throw new Error(`declined: ${JSON.stringify(out)}`)
      if (!state.txnId) throw new Error("no transaction ID in the authorize reply")
    })

    await step("a sandbox clear makes the Vault pay: its on-chain balance drops", async () => {
      await sdkRain.run({ op: "clear", txnId: state.txnId!, amountCents: "2000" })
      const after = await until("the Vault balance to drop", 25 * 60_000, async () => {
        const now = await balanceOf(state.vault!.address)
        log(`vault balance ${now}`)
        return now < vaultBefore ? now : undefined
      })
      expect(vaultBefore - after).toBe(rate(2000n))
    })

    await step("a co-signed withdraw moves funds to the user's balance", async () => {
      const units = rate(1000n) // 10 tokens
      const userBefore = await balanceOf(state.account!.getAddress())
      const r = await until("the co-signed withdraw", 10 * 60_000, async () => {
        try {
          return await state.card!.withdraw(state.vault!, units)
        } catch (e) {
          const body = (e as { body?: unknown }).body
          if (e instanceof Error && e.name === "CardApiError") {
            log(`withdraw retry: ${JSON.stringify(body)}`)
            return undefined
          }
          throw e
        }
      })
      log(`withdraw tx ${r.txHash}`)
      const userAfter = await until("the user's balance to rise", 5 * 60_000, async () => {
        const b = await balanceOf(state.account!.getAddress())
        return b > userBefore ? b : undefined
      })
      expect(userAfter - userBefore).toBe(units)
    })

    await step("request an independent withdrawal and see the card locked", async () => {
      const left = await balanceOf(state.vault!.address)
      const r = await state.card!.requestExit(state.vault!, left)
      log(`request_exit tx ${r.txHash}`)
      const status = await until("the card to be locked_exit", 15 * 60_000, async () => {
        const row = (await state.card!.cards()).find((c) => c.cardId === state.cardId)
        log(`card status ${row?.status}`)
        return row?.status === "locked_exit" ? row.status : undefined
      })
      expect(status).toBe("locked_exit")
    })

    log("SUMMARY " + results.map((r) => `${r.ok ? "PASS" : "FAIL"} ${r.name}`).join(" | "))
    rmSync(pxeDir, { recursive: true, force: true })
    expect(results.every((r) => r.ok)).toBe(true)
  })
})
