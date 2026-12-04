/**
 * Requires `pnpm sandbox:up --no-ticker`: the link SIPA factory, the account-service with link tickets on, and the
 * real oxide-relayer. The funder pays each link on L1. Every claim rides an L2 broadcast that only the relayer runs.
 * Run: pnpm --dir packages/sdk test:paylink-relayer test/sandbox/linkSipa.relayer.test.ts
 */
import { createHash } from "node:crypto"
import { request } from "node:http"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { AztecAddress, EthAddress } from "@aztec-labs/aztec.js/addresses"
import { BatchCall, type ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  fallback,
  http,
  keccak256,
  toBytes,
  toHex,
  zeroHash,
  type Address,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { foundry } from "viem/chains"
import { p256 } from "@noble/curves/p256"
import { secp256k1 } from "@noble/curves/secp256k1"
import { fixtureRequest, sharedStack } from "@obsidion/e2e-harness/suite-client"
import { broadcastL1Operation } from "@obsidion/app-client/broadcaster_calls.js"
import { BOOTSTRAP_SIGNATURE_HEADER } from "@obsidion/core/constants"
import {
  accountPersonalSignHash,
  getAuthKeys,
  predictAccountAddressLocally,
} from "@obsidion/l1-contracts/account.js"
import { MintableTokenAbi } from "@obsidion/l1-contracts/artifacts.js"
import { CANONICAL_ENTRY_POINT_V08, getUserOpHash } from "@obsidion/l1-contracts/entrypoint.js"
import {
  encodeRegistrationIntentData,
  encodeRegistrationRecord,
  type RegistrationIntent,
} from "@obsidion/l1-contracts/intent.js"
import type { BroadcastL1Operation } from "@obsidion/l1-contracts/l1_operation_calldata.js"
import {
  encodeLinkSipaDeployAndReclaim,
  linkSipaPortalDepositClaim,
  linkSipaTransferClaim,
  predictLinkSipaAddressLocally,
  readLinkSipaState,
  signLinkSipaClaim,
  type LinkSipaArgs,
} from "@obsidion/l1-contracts/link_sipa.js"
import {
  buildLinkSipaClaimOperation,
  buildLinkSipaReclaimOperation,
} from "@obsidion/l1-contracts/link_sipa_operation.js"
import { readUserAddress } from "@obsidion/l1-contracts/name_registry.js"
import { buildR1InstallUserOp } from "@obsidion/l1-contracts/r1_install.js"
import { predictSIPA, type SipaDeployArgs } from "@obsidion/l1-contracts/sipa_factory.js"
import { OxidePortalAbi } from "@oxide/l1-contracts/abis/OxidePortal.js"
import { computeRecipientCommitment } from "@oxide/oxide-lib/recipient_commitment.js"
import {
  BroadcasterContract,
  EcdsaK256AlphaAuthProvider,
  OxideSipaIntent,
  TokenService,
  assertSubsidySweepsSipa,
  buildSipaSweepBroadcasts,
  encodeRegistrationProofs,
  ensureContractRegisteredInPXE,
  getBroadcasterArtifact,
  loadTeeSigner,
  sipaFactoryOf,
} from "../../src/index.js"
import { readRegistrationSIPAImplementation } from "../../src/services/sipa/sipaIntents.js"
import { SipaSelfResolver } from "../../src/services/sipa/sipaSelfResolve.js"
import { epochDay } from "../../src/utils/helper.js"
import { SANDBOX_URL } from "../utils/constants.js"
import { advanceChain, setupTest, waitForBridgeMessage } from "../utils/index.js"
import { shareStackTokenImmutables } from "../utils/oxide/oxideTokenSandbox.js"
import { liveLinkSandbox } from "../utils/relayer/liveLinkSandbox.js"

/** Anvil's first account: the one funder the sandbox account-service takes link tickets from. */
const FUNDER_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80"
const LINK_AMOUNT = 10n * 10n ** 18n
const CHAIN_ID = 31337n
const DAY = 86_400n
const RELAYED = { timeout: 360_000, interval: 10_000 }

const sha256 = (preimage: string) =>
  `0x${createHash("sha256").update(preimage, "utf-8").digest("hex")}` as Hex

/** `fetch` refuses the account-service's sandbox port, 5060, as a blocked port. `node:http` does not. */
function postJson(
  url: string,
  body: object,
  headers: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: "POST", headers: { "content-type": "application/json", ...headers } },
      (res) => {
        let raw = ""
        res.on("data", (chunk) => (raw += chunk))
        res.on("end", () => {
          try {
            resolve({ status: res.statusCode ?? 0, json: JSON.parse(raw) })
          } catch (error) {
            reject(error)
          }
        })
      },
    )
    req.on("error", reject)
    req.end(JSON.stringify(body))
  })
}

describe("a link SIPA on the running stack", () => {
  let live: Awaited<ReturnType<typeof liveLinkSandbox>>
  let setup: Awaited<ReturnType<typeof setupTest>>
  let broadcaster: BroadcasterContract
  let signer: Awaited<ReturnType<typeof loadTeeSigner>>
  const funder = privateKeyToAccount(FUNDER_KEY)
  const funderWallet = createWalletClient({
    account: funder,
    chain: foundry,
    transport: http(process.env.L1_RPC_URL ?? "http://localhost:8545"),
  })

  const token = () => live.tuple.token as Address
  const portal = () => live.tuple.portal as Address
  const l1Now = async () => (await live.client.getBlock({ blockTag: "latest" })).timestamp
  const mine = () => advanceChain(setup.wallet, setup.accounts[0]!, setup.sponsoredFeePaymentMethod)

  /** A new link the funder paid `LINK_AMOUNT` to, and its key. */
  async function fundLink(expiresIn: bigint) {
    const key = generatePrivateKey()
    const args: LinkSipaArgs = {
      linkKey: privateKeyToAccount(key).address,
      funder: funder.address,
      expiry: (await l1Now()) + expiresIn,
    }
    const address = predictLinkSipaAddressLocally(live.factory, args)
    for (const [functionName, to] of [
      ["mint", funder.address],
      ["transfer", address],
    ] as const) {
      const hash = await funderWallet.writeContract({
        address: token(),
        abi: MintableTokenAbi,
        functionName,
        args: [to, LINK_AMOUNT],
      })
      await live.client.waitForTransactionReceipt({ hash })
    }
    return { key, args, address }
  }

  async function newAccount() {
    const account = await setup.wallet.createObsidionAccount(
      Fr.random(),
      new EcdsaK256AlphaAuthProvider(Fr.random().toBuffer()),
    )
    const tokens = await TokenService.create(
      setup.wallet,
      account,
      AztecAddress.fromStringUnsafe(live.tuple.l2Token),
      signer,
    )
    return { account, tokens }
  }

  /** Broadcasts as a funded sandbox account. Nothing in a link claim depends on who sends it. */
  async function publish(calls: ContractFunctionInteraction[]): Promise<void> {
    await new BatchCall(setup.wallet as never, calls).send({
      from: setup.accounts[0]!.getAddress(),
      fee: { paymentMethod: setup.sponsoredFeePaymentMethod },
    })
  }

  const publishOperation = (operation: BroadcastL1Operation) =>
    publish([broadcastL1Operation(broadcaster, operation)])

  /** Waits for the relayer to deposit for `commitment`, then credits it to `recipient` on L2. */
  async function claimDeposit(
    recipient: Awaited<ReturnType<typeof newAccount>>,
    commitment: Hex,
    secret: Fr,
    fromBlock: bigint,
  ): Promise<bigint> {
    const deposit = await vi.waitFor(async () => {
      await mine()
      const [log] = await live.client.getContractEvents({
        address: portal(),
        abi: OxidePortalAbi,
        eventName: "Deposit",
        args: { recipientCommitment: commitment },
        fromBlock,
      })
      if (!log) throw new Error(`no portal deposit for ${commitment} yet`)
      return log.args
    }, RELAYED)
    await waitForBridgeMessage(setup.node, Fr.fromHexString(deposit.key!))
    await recipient.tokens.claimSweptDeposit({
      inboxIndex: deposit.index!,
      amount: deposit.amount!,
      recipient: recipient.account.getAddress(),
      sharedSecretSalt: secret,
    })
    return deposit.amount!
  }

  /** Moves L1 and L2 time forward, then mines so the next L1 block carries it. */
  async function warpBy(seconds: number): Promise<void> {
    if (sharedStack()) await fixtureRequest("warp", { seconds })
    else {
      const res = await fetch(SANDBOX_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "nodeDebug_warpL2TimeAtLeastBy",
          params: [seconds],
        }),
      })
      const body = (await res.json()) as { error?: { message?: string } }
      if (body.error) throw new Error(`warp: ${body.error.message}`)
    }
    await mine()
  }

  beforeAll(async () => {
    live = await liveLinkSandbox()
    shareStackTokenImmutables(live.client, live.tuple)
    setup = await setupTest()
    const broadcasterAddress = AztecAddress.fromStringUnsafe(live.tuple.l2Broadcaster!)
    const broadcasterArtifact = await getBroadcasterArtifact()
    await ensureContractRegisteredInPXE(
      setup.wallet.pxe,
      setup.node,
      broadcasterAddress,
      async () => broadcasterArtifact,
    )
    broadcaster = BroadcasterContract.at(broadcasterAddress, broadcasterArtifact, setup.wallet)
    const signerClient = createPublicClient({
      chain: foundry,
      transport: fallback([http(process.env.L1_RPC_URL ?? "http://localhost:8545")]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2]
    signer = await loadTeeSigner(live.tuple.enclaveUrl, portal(), signerClient)
  })

  afterAll(async () => {
    await setup?.wallet.stop()
  })

  it("buys a new user's tag on ticket terms and bridges the rest to their account", async () => {
    const { tuple, client } = live
    const accountService = process.env.ACCOUNT_SERVICE_URL ?? "http://localhost:5060"
    const link = await fundLink(DAY)
    const fromBlock = await client.getBlockNumber()

    // The new user: a bootstrap key and an L2 account that nothing on chain knows yet.
    const bootstrap = privateKeyToAccount(generatePrivateKey())
    const subject = bootstrap.address.toLowerCase()
    const owner = predictAccountAddressLocally(tuple.accountFactory as Address, bootstrap.address)
    const user = await newAccount()
    const l2Address = user.account.getAddress()

    const post = async (path: string, preimage: string, body: object) =>
      postJson(`${accountService}${path}`, body, {
        [BOOTSTRAP_SIGNATURE_HEADER]: await bootstrap.sign({ hash: sha256(preimage) }),
      })

    // 1. The link's key buys the ticket: the service reads the funded link on L1.
    const expiry = link.args.expiry.toString()
    const redeemed = await post(
      "/domain/link-ticket",
      `OBSIDION_ACCT_AUTH_V1:LINK_TICKET:${link.args.linkKey.toLowerCase()}:${funder.address.toLowerCase()}:${expiry}:${subject}`,
      {
        keyId: subject,
        owner: subject,
        linkKey: link.args.linkKey,
        funder: funder.address,
        expiry,
        signature: await privateKeyToAccount(link.key).signMessage({
          message: `OBSIDION_ACCT_AUTH_V1:LINK_TICKET_KEY:${link.address.toLowerCase()}:${subject}`,
        }),
      },
    )
    expect(redeemed).toEqual({ status: 200, json: { status: "created" } })

    // 2. The name claim comes back on the ticket's terms: a reduced fee and no minimum.
    const nameHash = keccak256(toBytes(`link-${Date.now()}`))
    const signed = await post(
      "/domain/sign",
      `OBSIDION_ACCT_AUTH_V1:DOMAIN_SIGN:${nameHash.toLowerCase()}:${owner.toLowerCase()}`,
      { keyId: subject, nameHash, userAddress: owner },
    )
    expect(signed.status).toBe(200)
    const nameClaim = signed.json as {
      signature: Hex
      nonce: string
      deadline: string
      terms: { fee: string; minDeposit: string; nonce: string; deadline: string; signature: Hex }
    }
    const fee = BigInt(nameClaim.terms.fee)
    expect(fee).toBe(5n * 10n ** 17n)
    expect(BigInt(nameClaim.terms.minDeposit)).toBe(0n)

    // 3. The user's ordinary registration SIPA, derived from those terms.
    const stealthScalar =
      BigInt(`0x${Buffer.from(Fr.random().toBuffer()).toString("hex")}`) % secp256k1.CURVE.n
    const resolver = new SipaSelfResolver({ stealthScalar, selfSipaKey: Fr.random() })
    const resolution = await resolver.resolve(
      l2Address,
      epochDay(await l1Now()),
      7,
      EthAddress.fromString(owner),
    )
    const recipientCommitment = resolution.recipientHash.toString() as Hex
    const intent: RegistrationIntent = {
      owner,
      nameHash,
      record: {
        l2Address: l2Address.toString() as Hex,
        rollupVersion: BigInt(tuple.rollupVersion),
        publicKey: resolver.userPublicKey,
        resolverOperator: tuple.resolverOperator as Address,
      },
      fee,
      recipientCommitment,
      namePortalRecipient: zeroHash,
    }
    const intentData = encodeRegistrationIntentData(intent)
    const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
    const sipaArgs: SipaDeployArgs = {
      implementation: await readRegistrationSIPAImplementation(client, tuple),
      intentHash: keccak256(intentData),
      recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
      resweepable: false,
    }
    const sipa = await predictSIPA(client, sipaFactory, sipaArgs)
    const consentSig = await bootstrap.sign({
      hash: accountPersonalSignHash(
        owner,
        Number(CHAIN_ID),
        keccak256(
          encodeAbiParameters(
            [{ type: "bytes" }, { type: "uint256" }, { type: "address" }, { type: "address" }],
            [
              encodeRegistrationRecord(owner, nameHash, intent.record),
              CHAIN_ID,
              tuple.accountMetadataRegistry as Address,
              sipa,
            ],
          ),
        ),
      ),
    })
    const r1PublicKey = p256.getPublicKey(p256.utils.randomPrivateKey(), false)
    const r1Key = { qx: toHex(r1PublicKey.slice(1, 33)), qy: toHex(r1PublicKey.slice(33, 65)) }
    const keys = [{ key: r1Key, metadata: toHex("link-sipa-credential") }]
    const r1Install = {
      keys,
      signature: await bootstrap.sign({
        hash: await getUserOpHash(
          client,
          (tuple.entryPoint as Address | undefined) ?? CANONICAL_ENTRY_POINT_V08,
          buildR1InstallUserOp(owner, 0n, keys),
        ),
      }),
    }

    // 4. One broadcast: the link pays the registration SIPA, and the sweep waits for that balance.
    const routes = [
      {
        token: token(),
        portal: portal(),
        depositSubsidy: tuple.depositSubsidy as Address,
      },
    ]
    await assertSubsidySweepsSipa(client, {
      routes,
      sipaFactory,
      intent: OxideSipaIntent.Registration,
      deployArgs: sipaArgs,
      intentData,
      sipa,
    })
    const claim = linkSipaTransferClaim(token(), sipa, 0n)
    await publish([
      ...buildSipaSweepBroadcasts(await user.tokens.getTokenContract(), broadcaster, {
        recipient: l2Address,
        sharedSecretSalt: resolution.messageSecret,
        resweepable: false,
        intentHash: sipaArgs.intentHash,
        sipa,
        deployed: false,
        sipaFactory,
        intent: OxideSipaIntent.Registration,
        deployArgs: sipaArgs,
        intentData,
        proofs: encodeRegistrationProofs({
          consentSig,
          bootstrap: bootstrap.address,
          domainAuth: {
            nonce: BigInt(nameClaim.nonce),
            deadline: BigInt(nameClaim.deadline),
            signature: nameClaim.signature,
          },
          signedTerms: {
            fee,
            minDeposit: BigInt(nameClaim.terms.minDeposit),
            nonce: BigInt(nameClaim.terms.nonce),
            deadline: BigInt(nameClaim.terms.deadline),
            signature: nameClaim.terms.signature,
          },
          r1Install,
        }),
        operationExecutor: tuple.operationExecutor as Address,
        chainId: CHAIN_ID,
        routes,
      }),
      broadcastL1Operation(
        broadcaster,
        buildLinkSipaClaimOperation(
          live.factory,
          link.args,
          claim,
          await signLinkSipaClaim(link.key, link.address, CHAIN_ID, claim),
        ),
      ),
    ])

    // 5. The relayer runs both: the name is the user's, with their passkey installed.
    await vi.waitFor(async () => {
      await mine()
      const registered = await readUserAddress(client, tuple.registry as Address, nameHash)
      expect(registered.toLowerCase()).toBe(owner.toLowerCase())
    }, RELAYED)
    expect(await getAuthKeys(client, owner)).toContainEqual(keys[0])
    expect(await readLinkSipaState(client, live.factory, link.args, token())).toMatchObject({
      balance: 0n,
      claimed: true,
    })
    expect(await live.balance(sipa)).toBe(0n)

    // 6. What the fee left bridges to the user's L2 account.
    const deposited = await claimDeposit(
      user,
      recipientCommitment,
      resolution.messageSecret,
      fromBlock,
    )
    expect(deposited).toBe(LINK_AMOUNT - fee)
    expect(await user.tokens.getBalance()).toBe(LINK_AMOUNT - fee)
  })

  it("pays an account holder's L2 balance", async () => {
    const link = await fundLink(DAY)
    const fromBlock = await live.client.getBlockNumber()
    const holder = await newAccount()
    const secret = Fr.random()
    const commitment = (
      await computeRecipientCommitment(secret, holder.account.getAddress())
    ).toString() as Hex
    const claim = linkSipaPortalDepositClaim(token(), portal(), commitment, 0n)
    await publishOperation(
      buildLinkSipaClaimOperation(
        live.factory,
        link.args,
        claim,
        await signLinkSipaClaim(link.key, link.address, CHAIN_ID, claim),
      ),
    )

    expect(await claimDeposit(holder, commitment, secret, fromBlock)).toBe(LINK_AMOUNT)
    expect(await holder.tokens.getBalance()).toBe(LINK_AMOUNT)
    expect(await live.balance(link.address)).toBe(0n)
  })

  it("returns an expired link to the funder, on L2 or on L1", async () => {
    const [toL2, toL1] = [await fundLink(120n), await fundLink(120n)]
    const fromBlock = await live.client.getBlockNumber()
    const expiry = toL1.args.expiry
    await vi.waitFor(
      async () => {
        await warpBy(180)
        expect(await l1Now()).toBeGreaterThanOrEqual(expiry)
      },
      { timeout: 120_000, interval: 5_000 },
    )

    // To L2: the funder signs a portal deposit for their own account, and the relayer runs it.
    const funderL2 = await newAccount()
    const secret = Fr.random()
    const commitment = (
      await computeRecipientCommitment(secret, funderL2.account.getAddress())
    ).toString() as Hex
    const deposit = linkSipaPortalDepositClaim(token(), portal(), commitment, 0n)
    await publishOperation(
      buildLinkSipaReclaimOperation(
        live.factory,
        toL2.args,
        deposit,
        await signLinkSipaClaim(FUNDER_KEY, toL2.address, CHAIN_ID, deposit),
      ),
    )
    expect(await claimDeposit(funderL2, commitment, secret, fromBlock)).toBe(LINK_AMOUNT)
    expect(await funderL2.tokens.getBalance()).toBe(LINK_AMOUNT)

    // To L1: the funder signs a transfer to any address and sends it themselves.
    const l1Recipient = privateKeyToAccount(generatePrivateKey()).address
    const transfer = linkSipaTransferClaim(token(), l1Recipient, 0n)
    const hash = await funderWallet.sendTransaction({
      to: live.factory,
      data: encodeLinkSipaDeployAndReclaim(
        toL1.args,
        transfer,
        await signLinkSipaClaim(FUNDER_KEY, toL1.address, CHAIN_ID, transfer),
      ),
    })
    expect((await live.client.waitForTransactionReceipt({ hash })).status).toBe("success")
    expect(await live.balance(l1Recipient)).toBe(LINK_AMOUNT)
    expect(await live.balance(toL1.address)).toBe(0n)
  })
})
