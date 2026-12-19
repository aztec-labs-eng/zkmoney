/**
 * The account's own deposit address: a SIPA it derives from its master secret, the same address the
 * web wallet derives for itself. No resolver takes part, so an account without a zk.money name
 * receives too. Oxide's relayer sweeps an address only after a broadcast announces it, so the
 * account's sponsorship pays for that broadcast before the address goes to the wallet. The web
 * wallet's broadcast is ClaimFPC only (upstream hook: an announcement that takes any fee payment).
 */
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { BatchCall } from "@aztec-labs/aztec.js/contracts"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  deriveSelfSipaKey,
  getOxideToken,
  readSipaDeployed,
  registeredBroadcaster,
  requireTupleField,
  selfSipaResolverKeys,
  sipaSweepRoutes,
} from "@obsidion/front-core/headless"
import {
  OxideSipaIntent,
  SipaSelfResolver,
  assertSubsidySweepsSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  chainEpochDay,
  claimFpcSponsoredFee,
  deriveSelfSipaSecret,
  fetchSipaEvents,
  getBroadcasterArtifact,
  selfSipaNonce,
  sipaFactoryOf,
  type ObsidionWallet,
} from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import type { ZkMoneySponsorship } from "./sponsorship"

export interface SelfSipaDeps {
  wallet: ObsidionWallet
  account: { getAddress(): AztecAddress }
  /** The secret the account's own deposit addresses derive from. */
  depositSecret: Fr
  /** The L1 account that can recover a deposit the relayer never sweeps. */
  recoveryAccount: Address
  tuple: OxideEnvTuple
  /** The pinned deployment's table, which names the subsidies that sweep a deposit. */
  table: Parameters<typeof sipaSweepRoutes>[0]
  l1: PublicClient
  l1ChainId: number
  sponsorship: ZkMoneySponsorship
}

/**
 * Announces the account's next unused deposit address of the day and returns it. Each call spends
 * one sponsored L2 tx and resolves once the tx is mined.
 */
export async function announceSelfSipa(deps: SelfSipaDeps): Promise<Address> {
  const { wallet, tuple, l1, sponsorship } = deps
  const user = deps.account.getAddress()
  const l2Token = requireTupleField(tuple, "l2Token")
  const day = await chainEpochDay(wallet)
  const selfSipaKey = deriveSelfSipaKey(deps.depositSecret)
  const salts = new Set(
    (await fetchSipaEvents(wallet, AztecAddress.fromStringUnsafe(l2Token), user)).map((event) =>
      event.sharedSecretSalt.toString(),
    ),
  )
  let slot = 0
  while (salts.has(deriveSelfSipaSecret(selfSipaKey, day, selfSipaNonce(slot)).toString())) slot++
  const { sipaAddress, sipaArgs, intent, resolution } = await new SipaSelfResolver(
    selfSipaResolverKeys(deps.depositSecret),
  ).resolveAddress({
    protocol: tuple.sipaRecoveryProtocol ?? "legacy-eoa",
    user,
    recoveryAccount: deps.recoveryAccount,
    day,
    nonce: selfSipaNonce(slot),
    publicClient: l1,
    generation: tuple,
    rollupVersion: BigInt(requireTupleField(tuple, "rollupVersion")),
  })

  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Deposit)
  const routes = sipaSweepRoutes(deps.table, deps.l1ChainId, "deposit", sipaFactory)
  const deployed = await readSipaDeployed(l1, sipaAddress)
  if (!deployed && !("recoveryAddress" in sipaArgs)) {
    await assertSubsidySweepsSipa(l1, {
      routes,
      sipaFactory,
      intent: OxideSipaIntent.Deposit,
      deployArgs: sipaArgs,
      intentData: intent.intentData,
      sipa: sipaAddress,
    })
  }
  const [token, broadcaster] = await Promise.all([
    getOxideToken(wallet, wallet.contractService, l2Token),
    registeredBroadcaster({ broadcasterArtifact: () => getBroadcasterArtifact() }, wallet, tuple),
  ])
  const interactions = buildSipaSweepBroadcasts(token, broadcaster, {
    recipient: user,
    sharedSecretSalt: resolution.messageSecret,
    resweepable: sipaArgs.resweepable,
    intentHash: intent.intentHash,
    sipa: sipaAddress,
    deployed,
    sipaFactory,
    intent: OxideSipaIntent.Deposit,
    deployArgs: sipaArgs,
    intentData: intent.intentData,
    proofs: intent.proofs,
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    chainId: BigInt(deps.l1ChainId),
    routes,
  })

  // A fee payment method rides the account's own entrypoint, which batches the calls; the account
  // signs. ClaimFPC's entrypoint batches them with no signature, the subscription being the
  // eligibility. Either way the `SIPA` event goes to the account, so its PXE discovers the address.
  if (sponsorship.kind === "feePayment") {
    await new BatchCall(wallet, interactions).send({
      from: user,
      fee: { paymentMethod: await sponsorship.paymentMethod(wallet) },
    })
    return sipaAddress
  }
  const sponsor = await sponsorship.context({ wallet, contractService: wallet.contractService })
  const requests = await Promise.all(interactions.map((call) => call.request()))
  const common = {
    fpcAddress: sponsor.fpcAddress,
    fpcArtifact: sponsor.fpcArtifact,
    railId: sponsor.railId,
    policy: sponsor.policy,
    user,
    innerCalls: requests.flatMap((payload) => payload.calls),
    classWitnesses: [],
  }
  const payload = sponsor.subscribe
    ? await buildClaimSubscribePayload({ ...common, gate: sponsor.subscribe.gate })
    : await buildClaimSponsorPayload(common)
  await wallet.sendTx(payload, {
    from: NO_FROM,
    sendMessagesAs: user,
    additionalScopes: [user],
    fee: claimFpcSponsoredFee(sponsor.policy, common.innerCalls),
  })
  return sipaAddress
}
