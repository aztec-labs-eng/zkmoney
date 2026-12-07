/**
 * The card flows of vendor/zkmoney-card against the card services that `SANDBOX_CARD=1 pnpm sandbox:up` starts,
 * for the dev page `/dev/card`. The person's own account is the cardholder.
 *
 * Only a build with `VITE_CARD_SANDBOX=true` holds this module. Three parts are stand-ins:
 * - **zkPassport.** The application carries the one proof that the sandbox's false KYC verifier accepts.
 * - **The caller.** The header `Authorization: Sandbox <account address>` names the caller, which only the
 *   sandbox's cardholder API accepts.
 * - **The fee.** The canonical SponsoredFPC pays for the vault calls. The vault requires the cardholder account as
 *   its direct caller, so the ClaimFPC, which dispatches a sponsored send's calls itself, cannot send them.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { BlockNumber } from "@aztec-labs/aztec.js/fields"
import { SponsoredFeePaymentMethod } from "@aztec-labs/aztec.js/fee"
import { WalletError } from "@obsidion/core/errors"
import { accountKitOf, type Session } from "@obsidion/front-core"
import {
  buildTeeOperation,
  deriveAccountSecretKey,
  getSponsoredFPCInstance,
  getSponsoredFpcArtifact,
} from "@obsidion/sdk"
import {
  addVaultToWallet,
  cardholderClient,
  cardVault,
  depositCall,
  hashReapCard,
  pendingFirst,
  readVaultBalances,
  registerVault,
  registrationJson,
  TOKEN_UNITS_PER_CENT,
  vaultCommitment,
  vaultKeysOf,
  vaultRegistration,
  vaultSpendData,
  withdrawalCall,
  withdrawalRequestCall,
  WITHDRAW_DELAY,
  type Card,
  type VaultCall,
} from "@zkmoney-card/wallet"

/** The proof of `@zkmoney-card/cardholder-api/testing`, which the false KYC verifier of the sandbox accepts. */
const SANDBOX_PROOF = "valid-proof-of-the-api-fixture"
/** The one country of the sandbox's card program. */
export const SANDBOX_COUNTRY = "MX"

/** What sandbox-up reads from the card services' addresses for this page. */
export interface CardSandboxEnv {
  registry: string
  cardService: string
}

/** The card addresses of the build, or undefined when the dev server did not get them. */
export function cardSandboxEnv(): CardSandboxEnv | undefined {
  const registry = import.meta.env.VITE_CARD_REGISTRY as string | undefined
  const cardService = import.meta.env.VITE_CARD_SERVICE_ACCOUNT as string | undefined
  return registry && cardService ? { registry, cardService } : undefined
}

/** The node of the sandbox, which also serves the debug calls that move the chain time. */
const NODE_URL = (import.meta.env.VITE_NODE_URL as string | undefined) ?? "http://localhost:8080"

/** The age of a hold with no record at which the cardholder may free it: `OLD_HOLD` of the vault, 35 days. */
const STALE_HOLD_SECONDS = 35 * 24 * 60 * 60

export interface VaultLimits {
  perPurchase: bigint
  perDay: bigint
  spentToday: bigint
}

/**
 * The withdrawal request of a vault: `withdraw` needs the block of the request. The page keeps it in memory, so a
 * reload loses it, and a new request then replaces the lost one.
 */
export interface WithdrawalRequest {
  blockNumber: number
  amount: string
}

export const centsToUnits = (cents: number) => BigInt(cents) * TOKEN_UNITS_PER_CENT

/** A step of the false provider's control routes: the answer's JSON, or an error that names the refusal. */
async function control(path: string, body: object): Promise<Record<string, unknown>> {
  const response = await fetch(`/svc/card-control${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  })
  const text = await response.text()
  if (!response.ok) throw new WalletError("unknown", `${path} answered ${response.status} ${text}`)
  return JSON.parse(text) as Record<string, unknown>
}

/** A phone number and an email that no earlier applicant of this sandbox has: the provider refuses a repeat. */
function freshContact() {
  const digits = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte % 10).join("")
  return { email: `card-dev-${digits}@example.com`, phoneNumber: `+52155${digits}` }
}

/** Every card call of the dev page, over the session's wallet, account and token. */
export async function openCardSandbox(session: Session, env: CardSandboxEnv) {
  const { wallet, account, tokenService } = await accountKitOf(session)
  const keys = await session.auth.sessionKeys()
  if (!keys) throw new WalletError("account.locked", "wallet locked")
  const accountSecret = deriveAccountSecretKey(keys.secretKey)
  const cardholder = account.getAddress()
  const token = await tokenService.getTokenContract()
  const registry = AztecAddress.fromStringUnsafe(env.registry)
  const cardService = AztecAddress.fromStringUnsafe(env.cardService)
  const origin = globalThis.location.origin
  const send: typeof fetch = (input, init) => fetch(input, init)

  const client = cardholderClient({
    origin: `${origin}/svc/card`,
    fetch: send,
    authorize: async () => ({ Authorization: `Sandbox ${cardholder.toString()}` }),
  })

  /** The SponsoredFPC as the fee payer, registered in this PXE once. */
  let fee: Promise<{ paymentMethod: SponsoredFeePaymentMethod }> | undefined
  const sponsoredFee = () =>
    (fee ??= (async () => {
      const instance = await getSponsoredFPCInstance()
      await wallet.registerContract(instance, await getSponsoredFpcArtifact())
      return { paymentMethod: new SponsoredFeePaymentMethod(instance.address) }
    })().catch((error: unknown) => {
      fee = undefined
      throw error
    }))

  /**
   * The vault of the card, registered in this PXE. Its keys come from the account secret and the card ID, so
   * every device of the person computes the same vault.
   */
  const makeVault = async (cardId: string) => {
    const vault = await cardVault(
      wallet,
      { cardholder, card: await hashReapCard(cardId), token: token.address, registry },
      await vaultKeysOf(accountSecret, cardId),
    )
    await addVaultToWallet(wallet, vault, cardService)
    return vault
  }
  /** One vault per card for the page's life. A failure is tried again by the next step. */
  const vaults = new Map<string, ReturnType<typeof makeVault>>()
  const vaultOf = (cardId: string) => {
    let vault = vaults.get(cardId)
    if (!vault) {
      vault = makeVault(cardId)
      vaults.set(cardId, vault)
      vault.catch(() => vaults.delete(cardId))
    }
    return vault
  }

  /** The open withdrawal request of each vault, by vault address. */
  const requests = new Map<string, WithdrawalRequest>()

  /** Moves the chain time forward, which only a local network's node does. */
  const skipTime = async (seconds: number) => {
    const response = await fetch(NODE_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "nodeDebug_warpL2TimeAtLeastBy",
        params: [seconds],
      }),
    })
    const text = await response.text()
    const error = (JSON.parse(text) as { error?: { message?: string } }).error
    if (!response.ok || error) throw new WalletError("unknown", error?.message ?? text)
  }

  /** Sends a vault call of the cardholder that moves no tokens, so it needs no enclave signature. */
  const sendVaultCall = async (
    card: Card,
    call: (vault: Awaited<ReturnType<typeof makeVault>>) => VaultCall["interaction"],
  ) => {
    const vault = await vaultOf(card.cardId)
    const { receipt } = await call(vault).send({
      from: cardholder,
      additionalScopes: [vault.instance.address],
      fee: await sponsoredFee(),
    })
    return receipt.txHash.toString()
  }

  type Resolver = Awaited<ReturnType<typeof account.makeSpendMetadataResolver>>
  /**
   * Sends a vault call that moves tokens. The token call is nested in the vault call, so it is an `outerCall`
   * operation, and the enclave signs its effects as for any token transaction.
   */
  const sendTokenCall = async (call: VaultCall, resolveSpendMetadata: Resolver) => {
    const { paymentMethod } = await sponsoredFee()
    const { batchCall, sendOpts } = await buildTeeOperation(
      { wallet, node: wallet.node, paymentMethod },
      call.from,
      {
        tokenContract: token,
        signer: await session.teeSigner.ready(),
        operations: [
          {
            kind: "outerCall",
            interaction: call.interaction,
            authwits: call.authWitnesses,
            additionalScopes: call.additionalScopes,
          },
        ],
        buildOperationCall: (op, capsules) => {
          if (op.kind !== "outerCall") throw new WalletError("invariant", `operation ${op.kind}`)
          return op.interaction.with({ capsules, authWitnesses: op.authwits ?? [] })
        },
        resolveSpendMetadata,
        // A balance that came in as a deposit is spent from its deposit claims.
        resolveDepositSpendMetadata: await account.makeDepositSpendMetadataResolver(),
      },
    )
    const { receipt } = await batchCall.send({ from: call.from, ...sendOpts })
    return receipt.txHash.toString()
  }

  return {
    cardholder: cardholder.toString(),
    isEligible: () => client.isEligible(SANDBOX_COUNTRY),
    apply: () =>
      client.apply({
        proof: SANDBOX_PROOF,
        address: {
          country: SANDBOX_COUNTRY,
          town: "Ciudad de México",
          formattedAddress: "Calle Falsa 123, Ciudad de México",
        },
        ...freshContact(),
      }),
    applicationStatus: () => client.applicationStatus(),
    /** Acts as the provider: approves or declines the application in review. */
    decide: (approved: boolean) =>
      control("/sandbox/decide", { cardholderId: cardholder.toString(), approved }),
    issueCard: () => client.issueCard(),
    listCards: () => client.listCards(),
    lock: (card: Card) => (card.locked ? client.unlock(card.cardId) : client.lock(card.cardId)),
    replace: (card: Card) => client.replace(card.cardId),
    transactions: async (card: Card) =>
      pendingFirst((await client.listTransactions(card.cardId)).rows),

    vaultAddress: async (card: Card) => (await vaultOf(card.cardId)).instance.address.toString(),

    /** Deploys the vault with no public trace of its class or its address. */
    deployVault: async (card: Card) => {
      const vault = await vaultOf(card.cardId)
      // The options of `deployVaultCall`, sent through the deployment so that the fee call is in the payload.
      const { receipt } = await vault.deployment.send({
        from: cardholder,
        additionalScopes: [vault.instance.address],
        fee: await sponsoredFee(),
        skipClassPublication: true,
        skipInstancePublication: true,
        skipRegistration: true,
      })
      return receipt.txHash.toString()
    },

    /** Asks the cardholder API for a grant, and registers the vault and its privacy keys with the card service. */
    registerVault: async (card: Card) => {
      const vault = await vaultOf(card.cardId)
      const registration = await vaultRegistration(vault)
      const commitment = await vaultCommitment(vault.instance.address.toString(), registration.salt)
      const grant = await client.vaultGrant(card.cardId, commitment)
      return registerVault(
        { origin: `${origin}/svc/card-vaults`, fetch: send },
        registrationJson(registration),
        grant,
      )
    },

    /**
     * Moves `amount` token units from the primary balance into the vault. The vault pulls the tokens with a
     * witness of the account, so the transfer is the nested token call of an `outerCall` operation, and the
     * enclave signs its effects as for any token transaction.
     */
    deposit: async (card: Card, amount: bigint) => {
      const vault = await vaultOf(card.cardId)
      const call = await depositCall(wallet, vault, token, amount)
      return sendTokenCall(call, await account.makeSpendMetadataResolver())
    },

    /** The withdrawal request that the page sent for the vault and has not finished. */
    withdrawalRequest: async (card: Card) =>
      requests.get((await vaultOf(card.cardId)).instance.address.toString()),

    /** Asks the vault for a withdrawal of `amount` token units. A new request replaces the one before. */
    requestWithdrawal: async (card: Card, amount: bigint) => {
      const vault = await vaultOf(card.cardId)
      const call = withdrawalRequestCall(vault, amount)
      const { receipt } = await call.interaction.send({
        from: call.from,
        additionalScopes: call.additionalScopes,
        fee: await sponsoredFee(),
      })
      if (receipt.blockNumber === undefined) {
        throw new WalletError("unknown", `the request ${receipt.txHash.toString()} is in no block`)
      }
      const request = { blockNumber: Number(receipt.blockNumber), amount: amount.toString() }
      requests.set(vault.instance.address.toString(), request)
      return { txHash: receipt.txHash.toString(), ...request }
    },

    /** Moves the chain time past the withdraw delay, which only a local network's node does. */
    skipWithdrawDelay: () => skipTime(Number(WITHDRAW_DELAY) + 1),
    /** Moves the chain time past the age at which the cardholder may free a hold. */
    skipHoldAge: () => skipTime(STALE_HOLD_SECONDS + 1),

    /**
     * Finishes the requested withdrawal: the vault sends the amount to the primary balance. The spent note is the
     * vault's, so the enclave gets the vault's spend data for it.
     */
    withdraw: async (card: Card) => {
      const vault = await vaultOf(card.cardId)
      const address = vault.instance.address
      const request = requests.get(address.toString())
      if (!request)
        throw new WalletError("unknown", "the page has no withdrawal request of the vault")
      const ofAccount = await account.makeSpendMetadataResolver()
      const ofVault = await vaultSpendData(vault)
      const txHash = await sendTokenCall(
        withdrawalCall(vault, BlockNumber(request.blockNumber)),
        async (nullified) =>
          nullified.owner.equals(address)
            ? { creationTxHash: nullified.creationTxHash, ...ofVault }
            : ofAccount(nullified),
      )
      requests.delete(address.toString())
      return txHash
    },

    balances: async (card: Card) => readVaultBalances(await vaultOf(card.cardId)),

    /** The spending limits of the vault and what the day has used of the day limit, in token units. */
    limits: async (card: Card): Promise<VaultLimits> => {
      const vault = await vaultOf(card.cardId)
      const { result } = await vault.contract.methods.get_state().simulate({
        from: cardholder,
        additionalScopes: [vault.instance.address],
      })
      const state = result as { authorization_cap: bigint; day_cap: bigint; day_spent: bigint }
      return {
        perPurchase: state.authorization_cap,
        perDay: state.day_cap,
        spentToday: state.day_spent,
      }
    },

    /** Sets the limit of one purchase and of one day, in token units. The vault applies them at once. */
    setLimits: (card: Card, perPurchase: bigint, perDay: bigint) =>
      sendVaultCall(card, (vault) => vault.contract.methods.set_caps(perPurchase, perDay)),

    /**
     * Frees the hold of a purchase that got no record for 35 days. The vault's key of a card transaction is the 16
     * bytes of its UUID.
     */
    releaseStaleHold: (card: Card, transactionId: string) =>
      sendVaultCall(card, (vault) =>
        vault.contract.methods.release_stale_hold(BigInt(`0x${transactionId.replaceAll("-", "")}`)),
      ),

    /** The merchant details of one card transaction, or undefined when the provider has none. */
    transactionDetails: (card: Card, transactionId: string) =>
      client.readTransaction(card.cardId, transactionId),

    /** Acts as a merchant: an authorization of `cents` on the card. Gives the outcome and the transaction. */
    authorize: (card: Card, cents: number) =>
      control("/sandbox/simulate/authorize", { cardId: card.cardId, cents }),
    settle: (transactionId: string, cents: number) =>
      control("/sandbox/simulate/settle", { transactionId, cents }),
    refund: (transactionId: string, cents: number) =>
      control("/sandbox/simulate/refund", { transactionId, cents }),
  }
}

export type CardSandbox = Awaited<ReturnType<typeof openCardSandbox>>
