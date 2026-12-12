/**
 * A Node driver of the wallet's card code against a local Card System stack. Two phases:
 *
 *   account --dir <dir>
 *     Makes an MSK, keeps it in <dir>/account.json, and prints one JSON line {"address": "0x.."}: the
 *     address of the account's Schnorr (initializerless) account. Send it tokens, then run.
 *
 *   run --dir <dir> --config <config.json>
 *     Loads the account and runs, through the wallet's own SDK (PXE, `CardVaultService`, the Oxide
 *     two-pass token flow) and `CardClient` (the real Card API and Vault API): config, session,
 *     application, issue, Vault init, register, deposit, Vault figures, a co-signed withdrawal and a
 *     withdrawal request. One JSON line per step: {"step", "ok", "note"}. Exit 0 only if all pass.
 *
 * Run from `packages/sdk`:  pnpm exec tsx --conditions source scripts/card-cli.ts <phase> ...
 *
 * The account is the SDK's Schnorr test account, keyed by the MSK: the web wallet's passkey account
 * cannot run in Node. Everything else is what the web wallet runs. See `CardCliConfig` below.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { getSchnorrInitializerlessAccountContractAddress } from "@aztec-labs/accounts/schnorr"
import { loadContractArtifact } from "@aztec-labs/aztec.js/abi"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { SponsoredFPCContractArtifact } from "@aztec-labs/noir-contracts.js/SponsoredFPC"
import { deriveKeys, deriveMasterIncomingViewingSecretKey } from "@aztec-labs/stdlib/keys"
import { buildSpendMetadata } from "@oxide/oxide-client/spend_metadata.js"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import { CardClient, cardRefusal } from "../../front-core/src/card/cardClient.js"
import {
  cardCommitment,
  cardRequestId,
  publicKeyOf,
  recoveryKey,
  sessionKey,
  signSessionChallenge,
} from "../src/card/cardKeys.js"
import { CardVaultService } from "../src/card/CardVaultService.js"
import { sealVaultKeys } from "../src/card/vaultKeysSeal.js"
import { getSponsoredFPCInstance } from "../src/feePaymentMethod/sponsored_fpc.js"
import { ObsidionWalletTest } from "../src/obsidion/ObsidionWalletTest.js"

/** What `run` reads. Amounts are base units as decimal text; addresses and fields are `0x` hex. */
interface CardCliConfig {
  nodeUrl: string
  cardApiUrl: string
  vaultApiUrl: string
  /** The token the Vaults hold: its address and the artifact JSON of its contract. */
  token: { address: string; artifactPath: string }
  batcher: string
  signerRegistry: string
  cosignerRegistry: string
  maxNote: string
  /** The accepted Signer image, a field. */
  signerImage: string
  /** Headers on every Card API and Vault API call, such as `x-geo-country`. */
  headers?: Record<string, string>
  /** Card System accounts that send notes to a Vault. */
  senders?: string[]
  /** Caps of the new Vault. Default 500 and 1 000 tokens, at 18 decimals. */
  caps?: { perTx: string; perDay: string }
  /** What to deposit, and what to withdraw fast and by request. Default 100, 10 and 5 tokens. */
  amounts?: { deposit: string; withdraw: string; request: string }
  /**
   * A module that default-exports `(config) => Promise<RegisteredTeeSigner>`: the enclave the token
   * flow signs with. Without it the token steps (deposit, withdraw) fail, unless `skipTokenSteps`.
   */
  enclaveModule?: string
  skipTokenSteps?: boolean
}

const DAI = 10n ** 18n
const SALT = Fr.ZERO

const flag = (name: string): string => {
  const at = process.argv.indexOf(`--${name}`)
  const value = at < 0 ? undefined : process.argv[at + 1]
  if (!value) throw new Error(`Missing --${name}`)
  return value
}

function accountKeys(msk: Fr) {
  return { signingKey: deriveMasterIncomingViewingSecretKey(msk), salt: SALT }
}

async function account(): Promise<void> {
  const dir = resolve(flag("dir"))
  mkdirSync(dir, { recursive: true })
  const msk = Fr.random()
  const { signingKey, salt } = accountKeys(msk)
  const address = await getSchnorrInitializerlessAccountContractAddress(signingKey, salt, msk)
  writeFileSync(
    join(dir, "account.json"),
    JSON.stringify({ msk: msk.toString(), address: address.toString() }),
  )
  console.log(JSON.stringify({ address: address.toString() }))
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

async function until<T>(read: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const end = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await sleep(2000)
  }
}

async function run(): Promise<void> {
  const dir = resolve(flag("dir"))
  const cfg = JSON.parse(readFileSync(resolve(flag("config")), "utf8")) as CardCliConfig
  const { msk: mskText } = JSON.parse(readFileSync(join(dir, "account.json"), "utf8")) as {
    msk: string
  }
  const msk = Fr.fromString(mskText)
  const { signingKey, salt } = accountKeys(msk)
  let failed = false
  const emit = (step: string, ok: boolean, note: string) => {
    if (!ok) failed = true
    console.log(JSON.stringify({ step, ok, note }))
  }
  const step = async <T>(
    name: string,
    body: () => Promise<T>,
    note: (value: T) => string = () => "",
  ): Promise<T | undefined> => {
    try {
      const value = await body()
      emit(name, true, note(value))
      return value
    } catch (err) {
      const refusal = cardRefusal(err)
      emit(
        name,
        false,
        refusal
          ? `${refusal.status} ${refusal.error}`
          : err instanceof Error
          ? err.message
          : String(err),
      )
      return undefined
    }
  }

  // The wallet: the SDK's node PXE wallet, the account, the sponsored fee contract and the token.
  const node = createAztecNodeClient(cfg.nodeUrl)
  const wallet = await ObsidionWalletTest.create(node, { dataDirectory: join(dir, "pxe") })
  const manager = await wallet.createSchnorrAccount(
    msk,
    salt,
    signingKey,
    "schnorr_initializerless",
  )
  const address = await getSchnorrInitializerlessAccountContractAddress(signingKey, salt, msk)
  if (!(await manager.getCompleteAddress()).address.equals(address)) {
    throw new Error("The wallet's account address differs from the one `account` printed")
  }
  await wallet.pxe.registerContractClass(SponsoredFPCContractArtifact)
  await wallet.pxe.registerContract(await getSponsoredFPCInstance())

  const tokenAddress = AztecAddress.fromStringUnsafe(cfg.token.address)
  const tokenArtifact = loadContractArtifact(
    JSON.parse(readFileSync(resolve(cfg.token.artifactPath), "utf8")),
  )
  const tokenInstance = await node.getContract(tokenAddress)
  if (!tokenInstance)
    throw new Error(`The node has no contract at the token address ${cfg.token.address}`)
  await wallet.registerContract(tokenInstance, tokenArtifact)
  const tokenContract = Contract.at(tokenAddress, tokenArtifact, wallet)

  const keys = await deriveKeys(msk)
  const owner = { address, masterNullifierHidingKey: keys.masterNullifierHidingSecretKey }
  const resolvers = {
    makeSpendMetadataResolver:
      async () => async (nullified: { owner: AztecAddress; creationTxHash: never }) => {
        if (!nullified.owner.equals(owner.address))
          throw new Error(`Unexpected note owner ${nullified.owner.toString()}`)
        return buildSpendMetadata({
          secret: msk,
          salt,
          signingKey,
          initializerless: true,
          creationTxHash: nullified.creationTxHash,
        })
      },
    makeDepositSpendMetadataResolver: async () => async (recipient: AztecAddress) => {
      if (!recipient.equals(owner.address))
        throw new Error(`Unexpected deposit recipient ${recipient.toString()}`)
      return {
        ownerAddressPreimage: (await wallet.getAccountFromAddress(address)).getCompleteAddress(),
        masterNullifierHidingKey: owner.masterNullifierHidingKey,
      }
    },
  }

  let teeSigner: RegisteredTeeSigner | undefined
  if (cfg.enclaveModule) {
    const loaded = (await import(pathToFileURL(resolve(cfg.enclaveModule)).href)) as {
      default: (config: CardCliConfig) => Promise<RegisteredTeeSigner>
    }
    teeSigner = await loaded.default(cfg)
  }
  const missingEnclave = () => {
    if (!teeSigner) throw new Error("No enclave: the config has no enclaveModule")
    return teeSigner
  }

  const service = new CardVaultService(
    wallet,
    {
      getAddress: () => address,
      makeSpendMetadataResolver: resolvers.makeSpendMetadataResolver as never,
      makeDepositSpendMetadataResolver: resolvers.makeDepositSpendMetadataResolver as never,
    },
    { tokenAddress, getTokenContract: async () => tokenContract },
    // The service reads the signer when it first sends a token call.
    new Proxy({} as RegisteredTeeSigner, {
      get: (_target, key) => (missingEnclave() as never)[key],
    }),
    msk,
    {
      batcher: AztecAddress.fromStringUnsafe(cfg.batcher),
      signerRegistry: AztecAddress.fromStringUnsafe(cfg.signerRegistry),
      cosignerRegistry: AztecAddress.fromStringUnsafe(cfg.cosignerRegistry),
      maxNote: BigInt(cfg.maxNote),
      senders: (cfg.senders ?? []).map((a) => AztecAddress.fromStringUnsafe(a)),
    },
  )

  const sessionSecret = await sessionKey(msk)
  const sessionPublic = await publicKeyOf(sessionSecret)
  const client = new CardClient({
    cardApiUrl: cfg.cardApiUrl,
    vaultApiUrl: cfg.vaultApiUrl,
    headers: cfg.headers,
    signer: {
      publicKey: { x: sessionPublic.x.toString(), y: sessionPublic.y.toString() },
      signChallenge: (nonce) => signSessionChallenge(sessionSecret, nonce),
    },
  })
  const amounts = {
    deposit: BigInt(cfg.amounts?.deposit ?? 100n * DAI),
    withdraw: BigInt(cfg.amounts?.withdraw ?? 10n * DAI),
    request: BigInt(cfg.amounts?.request ?? 5n * DAI),
  }
  const caps = {
    perTx: BigInt(cfg.caps?.perTx ?? 500n * DAI),
    perDay: BigInt(cfg.caps?.perDay ?? 1000n * DAI),
  }
  const tokenSteps = !cfg.skipTokenSteps

  const vault = await service.vault(0)
  const vaultAddress = vault.address.toString()
  const managerConfig = await step(
    "config",
    () => client.config(),
    (c) => `manager key ${c.vaultManagerPublicKey.slice(0, 8)}…`,
  )
  await step(
    "session",
    () =>
      client.application().catch((err: unknown) => {
        if (cardRefusal(err)?.status === 404) return { status: "none" }
        throw err
      }),
    (a) => `application ${a.status}`,
  )

  const applied = await step(
    "apply",
    () =>
      client.apply({
        firstName: "Local",
        lastName: "Tester",
        birthDate: "1990-01-01",
        email: "local@example.com",
        country: "GB",
        address: "1 High St",
        city: "London",
        postalCode: "EC1A 1BB",
      }),
    (a) => a.status,
  )
  const approved =
    applied &&
    (await step("application approved", () =>
      until(
        async () => ((await client.application()).status === "approved" ? true : undefined),
        60_000,
        "the application to be approved",
      ),
    ))

  const issued =
    approved &&
    (await step(
      "issue",
      async () => client.issueCard(await cardRequestId(msk, 0, 0)),
      (c) => `card ${c.cardId}`,
    ))
  const cardId = issued ? issued.cardId : undefined

  const created =
    cardId &&
    (await step(
      "init Vault",
      async () => {
        if (await service.isInitialized(0)) return "already created"
        const sent = await service.init(vault, {
          salt: vault.salt,
          recovery: await publicKeyOf(await recoveryKey(msk)),
          perTx: caps.perTx,
          perDay: caps.perDay,
          images: [Fr.fromString(cfg.signerImage)],
          card: await cardCommitment(cardId, vault.salt),
        })
        await sent.txPromise
        if (!(await service.isInitialized(0)))
          throw new Error("The Vault reads as not created after init")
        return "created"
      },
      (note) => `${note} ${vaultAddress}`,
    ))

  const registered =
    created &&
    managerConfig &&
    cardId &&
    (await step(
      "register",
      async () => {
        await client.register(cardId, {
          vault: vaultAddress,
          controller: address.toString(),
          salt: vault.salt.toBigInt().toString(),
          keysCiphertext: await sealVaultKeys(
            vault.instance,
            vault.secretKey,
            managerConfig.vaultManagerPublicKey,
          ),
        })
        return until(
          async () => {
            const r = await client.registration(cardId)
            if (r.status === "rejected")
              throw new Error("The Vault Manager rejected the registration")
            return r.status === "registered" ? r.status : undefined
          },
          120_000,
          "the registration to be verified",
        )
      },
      (status) => `registration ${status}`,
    ))

  const deposited =
    registered &&
    tokenSteps &&
    (await step(
      "deposit",
      async () => {
        const sent = await service.deposit(vault, amounts.deposit)
        return (await sent.txPromise).txHash
      },
      (hash) => `tx ${hash}`,
    ))

  const funded =
    deposited &&
    (await step(
      "vault figures",
      () =>
        until(
          async () => {
            const figures = await client.vault(vaultAddress).catch(() => undefined)
            return figures && BigInt(figures.availableToWithdrawUnits) >= amounts.withdraw
              ? figures
              : undefined
          },
          180_000,
          "the deposit to be final in the Vault API",
        ),
      (f) => `deposited ${f.depositedUnits}, withdrawable ${f.availableToWithdrawUnits}`,
    ))

  const cosigned =
    funded &&
    (await step(
      "withdraw (co-signature)",
      () => client.withdraw(vaultAddress, amounts.withdraw),
      (c) => `expiry ${c.expiry}`,
    ))
  cosigned &&
    (await step(
      "withdraw_cosigned",
      async () => {
        const sent = await service.withdrawCosigned(vault, {
          amount: BigInt(cosigned.amountUnits),
          expiry: BigInt(cosigned.expiry),
          nonce: BigInt(cosigned.nonce),
          signature: cosigned.signature,
        })
        return (await sent.txPromise).txHash
      },
      (hash) => `tx ${hash}`,
    ))

  created &&
    (await step(
      "request_withdrawal",
      async () => {
        await (
          await service.requestWithdrawal(vault, amounts.request)
        ).txPromise
        const view = await service.read(vault)
        if (view.requests.length === 0) throw new Error("The Vault shows no withdrawal request")
        return view.requests[0]!
      },
      (r) => `amount ${r.amount}, due ${r.due}`,
    ))

  if (!tokenSteps) emit("token steps", true, "skipped by the config")
  process.exit(failed ? 1 : 0)
}

const phase = process.argv[2]
const main = phase === "account" ? account : phase === "run" ? run : undefined
if (!main) {
  console.error("usage: card-cli.ts account --dir <dir> | run --dir <dir> --config <json>")
  process.exit(2)
}
main().then(
  () => process.exit(0),
  (err) => {
    console.log(
      JSON.stringify({
        step: "fatal",
        ok: false,
        note: err instanceof Error ? err.message : String(err),
      }),
    )
    process.exit(1)
  },
)
