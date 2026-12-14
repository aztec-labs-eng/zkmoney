/**
 * ZKM-1787: a deposit recorded while the enclave signs a staged TEE send. Proving executes the
 * token again and selects the new deposit, so the proof spends other inputs than the simulation
 * the enclave signed. Before the check, the tx mined, the recipient's and the change notes failed
 * validation, and the consumed deposit was lost.
 *
 * The production claim, `TokenService.claimSweptDeposit` that the `sipaClaim` task runs, reads at
 * a fresh anchor, so it waits until the send submits. A deposit recorded outside the anchor gate
 * still changes the proof, and `sendTx` refuses that proof before submit. Both rails are covered:
 * `sendToken`, and `sendTokenSponsored` that the web send uses.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { computeAuthWitMessageHash } from "@aztec-labs/aztec.js/authorization"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { TxHash } from "@aztec-labs/stdlib/tx"
import { keccak256, toBytes, type Hex } from "viem"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import { emptyTransferMeta } from "@obsidion/core/constants"
import type { FrozenDepositDescriptor } from "@obsidion/core/types"
import type { RegisteredTeeSigner } from "@oxide/oxide-client/types.js"
import {
  computeIntentsOnlyAuthWitHash,
  padIntentHashes,
} from "../../../src/feePaymentMethod/index.js"
import type { ObsidionAccount } from "../../../src/obsidion/alpha/account/ObsidionAccount.js"
import { EcdsaK256AlphaAuthProvider } from "../../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import type { ClaimSponsorContext } from "../../../src/services/claimFpc/claimSponsor.js"
import {
  readSipaDepositsConsumed,
  sipaNullifierHidingKey,
} from "../../../src/services/sipa/sipaClaim.js"
import { buildSponsoredTeeOperation } from "../../../src/services/tee/sponsoredTeeOperation.js"
import { waitForSandboxL1ToL2Message } from "../../../src/utils/helper.js"
import {
  classWitnessFor,
  fixtureRail,
  makeNameClaimWitness,
  makeTestClaimFpcConfig,
  nameClaimGate,
  openRailSpec,
  setupClaimFPC,
  TEST_RAIL_REGISTERED,
} from "../../utils/claimFpc/claimFpcFixture.js"
import { TIMEOUT } from "../../utils/index.js"
import {
  l1PortalDeposit,
  setupOxideTokenSandbox,
  type OxideTokenSandbox,
} from "../../utils/oxide/oxideTokenSandbox.js"

const BOOTSTRAP_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex
const NAME_HASH = toBytes(keccak256(toBytes("zkm-1787-payer")))
const LOW = 40n
const HIGH = 100n
const SEND = 30n

let sandbox: OxideTokenSandbox
let payer: ObsidionAccount
let sponsor: ClaimSponsorContext

const authProvider = () =>
  new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer())

const bob = () => sandbox.accounts[1]!

/** Two L1 deposits to a fresh account: `low` first, so it has the lower inbox index. */
async function fundTwoDeposits() {
  const user = await sandbox.wallet.createObsidionAccount(Fr.random(), authProvider())
  const deposit = (amount: bigint) =>
    l1PortalDeposit({
      oxideStack: sandbox.oxideStack,
      recipient: user.getAddress(),
      amount,
      sharedSecretFr: Fr.random(),
    })
  const low = await deposit(LOW)
  const high = await deposit(HIGH)
  for (const d of [low, high])
    await waitForSandboxL1ToL2Message(sandbox.wallet.node, Fr.fromString(d.messageKey), {
      timeoutSeconds: 300,
    })
  expect(BigInt(low.messageLeafIndex)).toBeLessThan(BigInt(high.messageLeafIndex))
  return { user, low, high }
}

const claim = (user: ObsidionAccount, d: FrozenDepositDescriptor) =>
  sandbox.tokenService.claimSweptDeposit({
    inboxIndex: BigInt(d.messageLeafIndex),
    amount: BigInt(d.amount),
    recipient: user.getAddress(),
    sharedSecretSalt: Fr.fromString(d.sharedSecretSalt),
  })

/** Records the deposit straight into the PXE, outside the anchor gate. */
const storeOutsideGate = (user: ObsidionAccount, d: FrozenDepositDescriptor) =>
  sandbox.tokenContract
    .withWallet(sandbox.wallet)
    .methods.store_deposit(
      new Fr(BigInt(d.messageLeafIndex)),
      BigInt(d.amount),
      user.getAddress(),
      Fr.fromString(d.sharedSecretSalt),
    )
    .simulate({ from: user.getAddress() })
    .then(() => undefined)

/** The real enclave, keeping the nullifiers it signed; `duringSigning` runs and settles while it signs. */
function recordingSigner(duringSigning?: () => Promise<void>) {
  const seen = { requiredNullifiers: [] as `0x${string}`[] }
  const signer = new Proxy(sandbox.teeSigner, {
    get(target, prop, receiver) {
      if (prop === "signTokenOperation") {
        return async (op: Parameters<RegisteredTeeSigner["signTokenOperation"]>[0]) => {
          const [out] = await Promise.all([target.signTokenOperation(op), duringSigning?.()])
          seen.requiredNullifiers = out.requiredNullifiers.map((n) => n.toString())
          return out
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === "function" ? value.bind(target) : value
    },
  }) as RegisteredTeeSigner
  return { signer, seen }
}

const rails = {
  sendToken: async (user: ObsidionAccount) => {
    const sent = await sandbox.tokenService.sendToken(bob().getAddress(), SEND.toString(), {
      userAccount: user,
      useRawAmount: true,
      resolveSpendMetadata: sandbox.resolveSpendMetadata,
    })
    return (await sent.txPromise).txHash
  },
  sendTokenSponsored: async (user: ObsidionAccount) =>
    (
      await sandbox.tokenService.sendTokenSponsored(
        bob().getAddress(),
        SEND.toString(),
        { ...sponsor, payer: payer.getAddress() },
        { userAccount: user, useRawAmount: true },
      )
    ).txHash,
}
type Rail = keyof typeof rails

/** Sends 30 to Bob and reports what reached the chain; `duringSigning` runs while the enclave signs. */
async function sendAndRead(
  rail: Rail,
  funded: Awaited<ReturnType<typeof fundTwoDeposits>>,
  duringSigning?: () => Promise<void>,
) {
  const { user, low, high } = funded
  const { signer, seen } = recordingSigner(duringSigning)
  const bobBefore = await sandbox.tokenService.getBalance(bob())
  sandbox.tokenService.setTeeSigner(signer)
  let refusal: string | undefined
  let attestedMissing: number | undefined
  try {
    const txHash = await rails[rail](user)
    const effect = await sandbox.node.getTxEffect(TxHash.fromString(txHash))
    const nullifiers = effect!.data.nullifiers.map((n) => n.toString())
    attestedMissing = seen.requiredNullifiers.filter((n) => !nullifiers.includes(n)).length
  } catch (err) {
    refusal = (err as Error).name
  } finally {
    sandbox.tokenService.setTeeSigner(sandbox.teeSigner)
  }
  const masterNullifierHidingKey = await sipaNullifierHidingKey(user)
  const [lowSpent, highSpent] = await readSipaDepositsConsumed(
    sandbox.node,
    { l2Token: sandbox.tokenContract.address, masterNullifierHidingKey },
    [low, high].map((d) => d.messageKey as Hex),
  )
  return {
    refusal,
    attestedMissing,
    lowSpent,
    highSpent,
    user: await sandbox.tokenService.getBalance(user),
    bobDelta: (await sandbox.tokenService.getBalance(bob())) - bobBefore,
  }
}

const delivered = {
  refusal: undefined,
  attestedMissing: 0,
  lowSpent: true,
  highSpent: false,
  user: LOW + HIGH - SEND,
  bobDelta: SEND,
}

beforeAll(async () => {
  sandbox = await setupOxideTokenSandbox({ initialFundHuman: "1000" })
  const { wallet, node, tokenContract, teeSigner } = sandbox
  const payerSigns = authProvider()
  payer = await wallet.createObsidionAccount(Fr.random(), payerSigns)
  const funded = await sandbox.tokenService.sendToken(payer.getAddress(), (10n ** 19n).toString(), {
    userAccount: sandbox.accounts[0]!,
    useRawAmount: true,
    resolveSpendMetadata: sandbox.resolveSpendMetadata,
    resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
  })
  await funded.txPromise

  const fpc = await setupClaimFPC(
    wallet,
    sandbox.accounts[0]!,
    sandbox.sponsoredFeePaymentMethod,
    await makeTestClaimFpcConfig([openRailSpec({ maxTx: 8 })]),
  )
  const rail = fixtureRail(fpc, TEST_RAIL_REGISTERED)
  sponsor = {
    fpcAddress: fpc.fpcAddress,
    fpcArtifact: fpc.fpcArtifact,
    railId: rail.railId,
    gate: rail.gate,
    policy: rail.policy,
  }

  // The payer subscribes to the rail with a send of its own, as tokenService.payer does.
  const from = payer.getAddress()
  const accountArtifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
  const amount = 10n ** 18n
  const transfer = tokenContract.methods.transfer!(
    from,
    bob().getAddress(),
    amount,
    emptyTransferMeta(),
    0,
  )
  const chain = { chainId: payer.getChainId(), version: payer.getVersion() }
  const intent = await computeAuthWitMessageHash(
    { caller: fpc.fpcAddress, action: transfer },
    chain,
  )
  const accountCall = (
    await Contract.at(from, accountArtifact, wallet).methods.authorize_intents!(
      padIntentHashes([intent]),
    ).request()
  ).calls[0]!
  const { witness } = await makeNameClaimWitness(from, NAME_HASH, BOOTSTRAP_PK)
  const op = await buildSponsoredTeeOperation(
    { wallet, node },
    {
      ...sponsor,
      user: from,
      tokenContract: tokenContract as unknown as Contract,
      signer: teeSigner,
      operations: [
        { kind: "transfer", from, to: bob().getAddress(), amount, authwitNonce: new Fr(0n) },
      ],
      buildOperationCall: (o, capsules) => {
        if (o.kind !== "transfer") throw new Error(o.kind)
        return tokenContract.methods.transfer!(
          o.from,
          o.to,
          o.amount,
          emptyTransferMeta(),
          o.authwitNonce ?? 0,
        ).with({ capsules })
      },
      resolveSpendMetadata: await payer.makeSpendMetadataResolver(),
      resolveDepositSpendMetadata: await payer.makeDepositSpendMetadataResolver(),
      operationClassWitnesses: [undefined],
      accountCall: {
        call: accountCall,
        classWitness: await classWitnessFor(await payer.getContractInstance()),
      },
      intentHashes: [intent],
      combinedAuthWitness: await payerSigns.createAuthWit(
        await computeIntentsOnlyAuthWitHash(from, chain, [intent]),
      ),
      gate: nameClaimGate(witness),
    },
  )
  await wallet.sendTx(op.payload, {
    from: NO_FROM,
    sendMessagesAs: from,
    additionalScopes: [from, ...op.sendOpts.additionalScopes],
    finalize: op.sendOpts.finalize,
    fee: op.sendOpts.fee,
  })
}, TIMEOUT * 3)

afterAll(async () => {
  await sandbox?.wallet.stop?.()
})

describe.each(Object.keys(rails) as Rail[])(
  "%s: a deposit recorded while the enclave signs (ZKM-1787)",
  (rail) => {
    it(
      "delivers when both deposits were recorded before the send",
      async () => {
        const funded = await fundTwoDeposits()
        await claim(funded.user, funded.low)
        await claim(funded.user, funded.high)

        expect(await sendAndRead(rail, funded)).toEqual(delivered)
      },
      TIMEOUT * 3,
    )

    it(
      "holds a claim issued while the enclave signs until the send submits",
      async () => {
        const funded = await fundTwoDeposits()
        const { user, low, high } = funded
        await claim(user, high)
        // The sipaClaim task's next run asks for the lower-index sweep while the send is in flight.
        let lowClaim: Promise<void> | undefined
        const result = await sendAndRead(rail, funded, async () => {
          lowClaim = claim(user, low)
        })
        await lowClaim

        // The send proved without the low deposit, so it spent the high one.
        expect(result).toMatchObject({
          refusal: undefined,
          attestedMissing: 0,
          lowSpent: false,
          highSpent: true,
          bobDelta: SEND,
        })
        expect(await sandbox.tokenService.getBalance(user)).toBe(LOW + HIGH - SEND)
      },
      TIMEOUT * 3,
    )

    it(
      "refuses a proof that a deposit recorded outside the gate changed, and a retry delivers",
      async () => {
        const funded = await fundTwoDeposits()
        const { user, low, high } = funded
        await claim(user, high)
        expect(await sendAndRead(rail, funded, () => storeOutsideGate(user, low))).toEqual({
          refusal: "SignOutputMismatchError",
          attestedMissing: undefined,
          lowSpent: false,
          highSpent: false,
          user: LOW + HIGH,
          bobDelta: 0n,
        })

        expect(await sendAndRead(rail, funded)).toEqual(delivered)
      },
      TIMEOUT * 3,
    )
  },
)
