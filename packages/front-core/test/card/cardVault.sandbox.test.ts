/**
 * The card vault of a real alpha account, on the local wallet sandbox with the card services
 * (`SANDBOX_CARD=1 pnpm sandbox:up`): make, register, deposit, a purchase hold, a withdrawal after
 * the delay, and a second session of the same account that finds the vault. A second person's
 * account runs the `CardVaults` contract on the port over the service.
 *
 * The account is the alpha account with a K256 signer (`ObsidionAccountAlphaTest`): node has no
 * passkey. The enclave is the sandbox's mock oxide enclave.
 *
 * Run: pnpm test:sandbox test/card/cardVault.sandbox.test.ts
 *
 * CARD_SANDBOX_JSON names the card start file's JSON (default
 * /tmp/webwallet-sandbox-logs/card-sandbox.json). ENCLAVE_URL, AZTEC_NODE_URL and L1_RPC_URL
 * override the sandbox defaults.
 */
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { type BlockNumber, Fr } from "@aztec-labs/aztec.js/fields"
import { createAztecNodeClient } from "@aztec-labs/aztec.js/node"
import { createAztecNodeDebugClient } from "@aztec-labs/stdlib/interfaces/client"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import {
  ContractService,
  DEFAULT_CONTRACTS,
  Network,
  NodeContractServiceStorage,
  type RegisteredTeeSigner,
  TokenService,
  loadTeeSigner,
  readOxideTokenImmutables,
  registerSponsoredFeePaymentMethod,
  warpSandboxTimeTo,
} from "@obsidion/sdk"
import { ObsidionWalletTest, depositThroughPortal } from "@obsidion/sdk/test"
import {
  type CardVault,
  USD,
  WITHDRAW_DELAY,
  cardholderClient,
  hashReapCard,
} from "@zkmoney-card/wallet"
import {
  type Hex,
  createPublicClient,
  createWalletClient,
  fallback,
  http,
  parseAbi,
  parseEther,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { EcdsaK256AlphaAuthProvider } from "../../../sdk/src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  type CardVaultService,
  createCardVaults,
  createCardVaultService,
} from "@obsidion/front-core/card-vault"
import { httpCardholderService } from "../../src/card/httpCardholder"
import { openDatabase } from "../../src/engine/store/database"
import { memoryBackend } from "../../src/engine/store/memoryBackend"
import { cardVaultsContract } from "./cardVaultsContract"

const card = JSON.parse(
  readFileSync(
    process.env.CARD_SANDBOX_JSON ?? "/tmp/webwallet-sandbox-logs/card-sandbox.json",
    "utf8",
  ),
) as {
  origins: Record<"control" | "cardholderApi" | "vaults" | "waitlist", string>
  addresses: Record<"token" | "portal" | "registry" | "cardServiceAccount", string>
}
const NODE_URL = process.env.AZTEC_NODE_URL ?? "http://localhost:8080"
const L1_RPC_URL = process.env.L1_RPC_URL ?? "http://localhost:8545"
const ENCLAVE_URL = process.env.ENCLAVE_URL ?? "http://localhost:5071/rpc"
// The false KYC verifier of the card start file accepts this proof.
const PROOF = "valid-proof-of-the-api-fixture"
// The card service reads each vault every 10 seconds.
const VAULT_READ_MS = 12_000

const PRIMARY = 300n * USD
const DEPOSIT = 200n * USD
const PURCHASE_CENTS = 4000
const HELD = 40n * USD

const node = createAztecNodeClient(NODE_URL)
const l1 = () =>
  createPublicClient({
    chain: foundry,
    transport: fallback([http(L1_RPC_URL)]),
  }) as unknown as Parameters<typeof loadTeeSigner>[2]
const portal = new OxidePortalContract(l1(), card.addresses.portal as Hex)
const token = AztecAddress.fromStringUnsafe(card.addresses.token)

/** A person: one master secret and one signer, on every device. */
const newPerson = () => ({
  msk: Fr.random(),
  signingKey: new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
})
const person = newPerson()

type Session = Awaited<ReturnType<typeof openSession>>
const directories: string[] = []
const sessions: Session[] = []

/** A wallet over a new PXE, with the person's alpha account and a card vault service. */
async function openSession(teeSigner: RegisteredTeeSigner, { msk, signingKey } = person) {
  const dataDirectory = join(tmpdir(), `card-vault-pxe-${Math.random().toString(16).slice(2)}`)
  directories.push(dataDirectory)
  const wallet = await ObsidionWalletTest.create(node, { dataDirectory }, undefined, {
    contractService: (node, pxe) =>
      new ContractService(
        new NodeContractServiceStorage(Network.SANDBOX),
        node,
        pxe,
        Network.SANDBOX,
        { source: "local-ledger", oxideEnvProfile: null },
      ),
    tokenImmutables: () => readOxideTokenImmutables(portal),
  })
  await wallet.contractService.setContractAddress(DEFAULT_CONTRACTS.oxideToken, token)
  const feePaymentMethod = await registerSponsoredFeePaymentMethod(wallet.pxe)
  const account = await wallet.createObsidionAccount(
    msk,
    new EcdsaK256AlphaAuthProvider(signingKey),
  )
  const tokenService = await TokenService.create(wallet, account, token, teeSigner)
  const service = createCardVaultService({
    wallet,
    account,
    tokenService,
    masterSecretKey: async () => msk,
    cardOf: hashReapCard,
    registry: AztecAddress.fromStringUnsafe(card.addresses.registry),
    cardService: AztecAddress.fromStringUnsafe(card.addresses.cardServiceAccount),
    feePaymentMethod,
  })
  const session = { wallet, account, tokenService, service }
  sessions.push(session)
  return session
}

/** Bridges `amount` of the vault token from L1 to `recipient`, and stores the deposit in its PXE. */
async function fundPrimaryBalance({ account, tokenService }: Session, amount: bigint) {
  const depositorKey = generatePrivateKey()
  const depositor = privateKeyToAccount(depositorKey)
  const transport = http(L1_RPC_URL)
  const publicClient = createPublicClient({ chain: foundry, transport })
  await publicClient.request({
    method: "anvil_setBalance",
    params: [depositor.address, `0x${parseEther("1").toString(16)}`],
  } as never)
  const underlying = (await portal.getUnderlying()).toString() as Hex
  const mint = await createWalletClient({
    account: depositor,
    chain: foundry,
    transport,
  }).writeContract({
    address: underlying,
    abi: parseAbi(["function mint(address to, uint256 amount)"]),
    functionName: "mint",
    args: [depositor.address, amount],
  })
  await publicClient.waitForTransactionReceipt({ hash: mint })
  const debug = createAztecNodeDebugClient(NODE_URL)
  const params = await depositThroughPortal({
    l1RpcUrl: L1_RPC_URL,
    node,
    token: underlying,
    portal: card.addresses.portal as Hex,
    depositorKey,
    recipient: account.getAddress(),
    amount,
    advance: () => debug.warpL2TimeAtLeastBy(1),
  })
  await tokenService.claimSweptDeposit({
    inboxIndex: BigInt(params.leafIndex),
    amount,
    recipient: account.getAddress(),
    sharedSecretSalt: Fr.fromString(params.messageSecret),
  })
}

async function control(path: string, body: object) {
  const response = await fetch(`${card.origins.control}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  })
  expect(response.ok, `${path} answers ${response.status}`).toBe(true)
  return (await response.json()) as Record<string, unknown>
}

/**
 * Sends with an operation id and an `onTxHash` that records the hash, and checks that the wallet
 * gave the hash before the send resolved, and that it is the sent tx's.
 */
async function tracked<T extends { txHash: string }>(
  send: (attempt: {
    operationId: string
    onTxHash: (txHash: string) => Promise<void>
  }) => Promise<T>,
): Promise<T> {
  const hashes: string[] = []
  const operationId = `card-vault-${Math.random().toString(16).slice(2)}`
  const sent = await send({ operationId, onTxHash: async (txHash) => void hashes.push(txHash) })
  expect(hashes).toEqual([sent.txHash])
  return sent
}

/** Reads the vault until `done` holds, or fails after `tries` reads. */
async function balancesWhen(
  service: CardVaultService,
  vault: CardVault,
  done: (balances: Awaited<ReturnType<CardVaultService["balances"]>>) => boolean,
  tries = 60,
) {
  let balances = await service.balances(vault)
  for (let i = 0; !done(balances) && i < tries; i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000))
    balances = await service.balances(vault)
  }
  return balances
}

/**
 * SKIPPED since the card submodule moved to the User-Provider Proxy (`/card/...`): this suite drives
 * the first card services (vault grants, `POST /vaults` of the card service, a vault per card ID),
 * which the card repo's sandbox no longer runs. The vault service now makes one vault per account,
 * adds each card with `add_card`, and registers it with sealed keys (`cardVaults.test.ts` covers
 * the order; `web-wallet/test/card/devServices.sandbox.test.ts` covers the services). A rewrite
 * needs the sandbox on the Aztec L2 (`SANDBOX_L2=aztec`).
 */
describe.skip("card vault of an alpha account", () => {
  let teeSigner: RegisteredTeeSigner
  let first: Session
  let cardId: string
  let vault: CardVault
  let requestBlock: BlockNumber

  beforeAll(async () => {
    teeSigner = await loadTeeSigner(ENCLAVE_URL, card.addresses.portal as Hex, l1())
    first = await openSession(teeSigner)
    await fundPrimaryBalance(first, PRIMARY)
    expect(await first.tokenService.getBalance(first.account)).toBe(PRIMARY)
  })

  afterAll(async () => {
    for (const { wallet } of sessions) await wallet.stop?.()
    for (const directory of directories) rmSync(directory, { recursive: true, force: true })
  })

  it("issues a card to the approved applicant", async () => {
    const address = first.account.getAddress().toString()
    const client = cardholderClient({
      origin: card.origins.cardholderApi,
      fetch,
      authorize: async () => ({ Authorization: `Sandbox ${address}` }),
    })
    const run = Date.now()
    expect(
      await client.apply({
        proof: PROOF,
        address: { country: "MX", town: "Ciudad de México", formattedAddress: "Calle Falsa 123" },
        email: `card-vault-${run}@example.com`,
        phoneNumber: `+52155${String(run).slice(-8)}`,
      }),
    ).toBe("pending")
    await control("/sandbox/decide", { cardholderId: address, approved: true })
    // The API reads the decision when it answers the status.
    expect(await client.applicationStatus()).toBe("approved")
    const issued = await client.issueCard()
    expect(issued.status).toBe("active")
    cardId = issued.cardId
  })

  it("makes the vault and registers it with the card service", async () => {
    vault = await first.service.vaultOf(cardId)
    expect(await first.service.isDeployed(vault)).toBe(false)
    await tracked((attempt) => first.service.deploy(vault, attempt))
    expect(await first.service.isDeployed(vault)).toBe(true)

    const address = first.account.getAddress().toString()
    const client = cardholderClient({
      origin: card.origins.cardholderApi,
      fetch,
      authorize: async () => ({ Authorization: `Sandbox ${address}` }),
    })
    const prepared = await first.service.prepareRegistration(vault)
    const grant = await client.vaultGrant(cardId, prepared.commitment)
    const response = await fetch(`${card.origins.vaults}/vaults`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(first.service.registrationBody(prepared, grant)),
    })
    expect(await response.json()).toEqual({ vault: "added" })
  })

  it("deposits from the primary balance in one transaction", async () => {
    await tracked((attempt) => first.service.deposit(vault, DEPOSIT, attempt))
    expect(await first.service.balances(vault)).toEqual({
      available: DEPOSIT,
      held: 0n,
      unusedRefunds: 0n,
    })
    expect(await first.tokenService.getBalance(first.account)).toBe(PRIMARY - DEPOSIT)
  })

  it("holds an approved purchase", async () => {
    // The card service sees the deposit at one of its vault reads. A purchase before that read is
    // declined and holds nothing, so the test asks again.
    let outcome: unknown
    for (let i = 0; outcome !== "authorized" && i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, VAULT_READ_MS))
      ;({ outcome } = await control("/sandbox/simulate/authorize", {
        cardId,
        cents: PURCHASE_CENTS,
      }))
    }
    expect(outcome).toBe("authorized")
    const balances = await balancesWhen(first.service, vault, ({ held }) => held === HELD)
    expect(balances).toMatchObject({ available: DEPOSIT - HELD, held: HELD })
  })

  it("withdraws the free funds after the delay", async () => {
    const free = DEPOSIT - HELD
    ;({ blockNumber: requestBlock } = await tracked((attempt) =>
      first.service.requestWithdrawal(vault, free, attempt),
    ))
    const requestTime = (await node.getBlockData(requestBlock))?.header.globalVariables.timestamp
    if (requestTime === undefined) throw new Error(`block ${requestBlock} has no header`)
    await warpSandboxTimeTo(node, Number(requestTime + WITHDRAW_DELAY + 1n), { nodeUrl: NODE_URL })

    await tracked((attempt) => first.service.withdraw(vault, requestBlock, attempt))
    expect(await first.service.balances(vault)).toMatchObject({ available: 0n, held: HELD })
    expect(await first.tokenService.getBalance(first.account)).toBe(PRIMARY - HELD)
  })

  it("finds the vault and its balance from a second session of the same account", async () => {
    const second = await openSession(teeSigner)
    expect(second.account.getAddress()).toEqual(first.account.getAddress())
    const found = await second.service.vaultOf(cardId)
    expect(found.instance.address).toEqual(vault.instance.address)
    expect(await second.service.isDeployed(found)).toBe(true)
    const balances = await balancesWhen(second.service, found, ({ held }) => held === HELD, 10)
    expect(balances).toMatchObject({ available: 0n, held: HELD })
  })
})

describe.skip("the card vaults port over the vault service", () => {
  cardVaultsContract(async () => {
    const teeSigner = await loadTeeSigner(ENCLAVE_URL, card.addresses.portal as Hex, l1())
    const session = await openSession(teeSigner, newPerson())
    await fundPrimaryBalance(session, PRIMARY)
    const caller = session.account.getAddress().toString()
    const cardholder = httpCardholderService(
      {
        cardholderApiUrl: card.origins.cardholderApi,
        cardVaultsUrl: card.origins.vaults,
        waitlistUrl: card.origins.waitlist,
        sandbox: true,
      },
      { fetch, caller: () => caller },
    )
    const run = Date.now()
    await cardholder.apply({
      proof: PROOF,
      address: { country: "MX", town: "Ciudad de México", formattedAddress: "Calle Falsa 123" },
      email: `card-vaults-${run}@example.com`,
      phoneNumber: `+52155${String(run).slice(-8)}`,
    })
    await control("/sandbox/decide", { cardholderId: caller, approved: true })
    expect(await cardholder.applicationStatus()).toBe("approved")
    const { cardId } = await cardholder.issueCard()
    return {
      vaults: createCardVaults({
        service: session.service,
        cardholder: async () => cardholder,
        db: openDatabase(memoryBackend()),
      }),
      cardId,
      async passDelay(withdrawableAt) {
        await warpSandboxTimeTo(node, Math.ceil(withdrawableAt / 1000) + 1, { nodeUrl: NODE_URL })
      },
    }
  }, 900_000)
})
