import { WalletError } from "@obsidion/core/errors"
import { getOxideToken } from "../../oxide/oxideTokenContract"
import type { Address } from "viem"
import { NO_FROM } from "@aztec-labs/aztec.js/account"
import type { ContractFunctionInteraction } from "@aztec-labs/aztec.js/contracts"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { Fr } from "@aztec-labs/aztec.js/fields"
import {
  assertSubsidySweepsSipa,
  buildClaimSponsorPayload,
  buildClaimSubscribePayload,
  buildSipaSweepBroadcasts,
  claimFpcSponsoredFee,
  encodeRegistrationProofs,
  BroadcasterContract,
  OxideSipaIntent,
  noticeboardPostInteractions,
  sipaFactoryOf,
  type ContractService,
  ensureContractRegisteredInPXE,
  RAIL_REGISTRATION_BROADCAST,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { composeWireNameHash } from "../../core/services/wireDomain"
import { requireTupleField, type RegistrationPageChain } from "./registrationFacts"
import type {
  RegistrationBroadcaster,
  RegistrationBroadcastPayload,
} from "../../oxide/oxideRegistration"

import type { ClaimSponsorDeps } from "../sponsorship/claimSponsorship"
import { readSipaDeployed } from "../deposits/sipaSweep"
import { getSipaSweepRoutes } from "../deposits/sipaSweepRoutes"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"

export interface RegistrationBroadcasterDeps {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  handle: string
  session: ClaimSponsorDeps["session"]
}

export async function cacheFreshClaim(
  deps: Pick<RegistrationBroadcasterDeps, "account" | "handle" | "session">,
  payload: RegistrationBroadcastPayload,
): Promise<void> {
  const tuple = await deps.session.page.chain.oxideTuple.read()
  await deps.session.nameClaims.put({
    address: deps.account.getAddress().toString(),
    handle: deps.handle,
    nameHash: composeWireNameHash(deps.handle, requireTupleField(tuple, "ensDomain")),
    nonce: String(payload.domainAuth.nonce),
    deadline: String(payload.domainAuth.deadline),
    signature: payload.domainAuth.signature,
    ...(payload.signedTerms.signature !== "0x"
      ? {
          terms: {
            fee: String(payload.signedTerms.fee),
            minDeposit: String(payload.signedTerms.minDeposit),
            nonce: String(payload.signedTerms.nonce),
            deadline: String(payload.signedTerms.deadline),
            signature: payload.signedTerms.signature,
          },
        }
      : {}),
  })
}

export async function registeredBroadcaster(
  chain: Pick<RegistrationPageChain, "broadcasterArtifact">,
  wallet: ObsidionWallet,
  tuple: OxideEnvTuple,
): Promise<BroadcasterContract> {
  const address = AztecAddress.fromStringUnsafe(requireTupleField(tuple, "l2Broadcaster"))
  const instance = await wallet.node.getContract(address)
  if (!instance)
    throw new WalletError("config.invalid", `Broadcaster instance not found at ${address}`)
  const artifact = await chain.broadcasterArtifact(wallet, address, instance)
  await ensureContractRegisteredInPXE(
    wallet.pxe,
    { getContract: async () => instance },
    address,
    async () => artifact,
  )
  return BroadcasterContract.at(address, artifact, wallet as never)
}

export async function registrationBroadcastCalls(
  deps: Omit<RegistrationBroadcasterDeps, "account" | "handle">,
  payload: RegistrationBroadcastPayload,
): Promise<{ calls: ContractFunctionInteraction[]; tokens: Address[] }> {
  const { wallet, contractService } = deps
  const { config, chain } = deps.session.page
  const tuple = await chain.feeTokenBridgeTuple.read()
  const l1 = chain.l1Client()
  const sipaFactory = sipaFactoryOf(tuple, OxideSipaIntent.Registration)
  const routes = getSipaSweepRoutes(
    deps.session.page,
    tuple,
    payload.sipaArgs,
    "registration",
    bridgeUnderlying(tuple),
  )
  const [deployed, broadcaster, token, sweepRoutes, recovery] = await Promise.all([
    readSipaDeployed(l1, payload.sipaAddress).then(async (deployed) => {
      if (!deployed) {
        await assertSubsidySweepsSipa(l1, {
          routes: await routes,
          sipaFactory,
          intent: OxideSipaIntent.Registration,
          deployArgs: payload.sipaArgs,
          intentData: payload.registrationData,
          sipa: payload.sipaAddress,
        })
      }
      return deployed
    }),
    registeredBroadcaster(chain, wallet, tuple),
    getOxideToken(wallet, contractService, requireTupleField(tuple, "l2Token")),
    routes,
    noticeboardPostInteractions(wallet, contractService, payload.recovery),
  ])
  const sweeps = await buildSipaSweepBroadcasts(token, broadcaster, {
    recipient: AztecAddress.fromStringUnsafe(payload.recipient),
    sharedSecretSalt: Fr.fromString(payload.sharedSecretSalt),
    resweepable: payload.sipaArgs.resweepable,
    intentHash: payload.sipaArgs.intentHash,
    sipa: payload.sipaAddress,
    deployed,
    sipaFactory,
    intent: OxideSipaIntent.Registration,
    deployArgs: payload.sipaArgs,
    intentData: payload.registrationData,
    proofs: encodeRegistrationProofs({
      consentSig: payload.consentSig,
      bootstrap: payload.bootstrap,
      domainAuth: payload.domainAuth,
      signedTerms: payload.signedTerms,
      r1Install: payload.r1Install,
    }),
    operationExecutor: requireTupleField(tuple, "operationExecutor") as Address,
    chainId: BigInt(config.l1ChainId),
    routes: sweepRoutes,
  })
  return { calls: [...sweeps, ...recovery], tokens: sweepRoutes.map((r) => r.token) }
}

export function createRegistrationBroadcaster(
  deps: RegistrationBroadcasterDeps,
): RegistrationBroadcaster {
  const { session, wallet, account, contractService } = deps
  return async (payload: RegistrationBroadcastPayload, attempt = {}) => {
    const address = account.getAddress()
    await cacheFreshClaim(deps, payload)
    const [sponsor, { broadcastCalls, tokens }] = await Promise.all([
      session.page.sponsors.context(
        { session, wallet, account, contractService },
        RAIL_REGISTRATION_BROADCAST,
      ),
      registrationBroadcastCalls(deps, payload).then(async ({ calls, tokens }) => ({
        broadcastCalls: (
          await Promise.all(calls.map((call) => call.request()))
        ).flatMap((request) => request.calls),
        tokens,
      })),
    ])
    const { fpcAddress, fpcArtifact, railId, policy, subscribe } = sponsor

    const common = {
      fpcAddress,
      fpcArtifact,
      railId,
      policy,
      user: address,
      innerCalls: broadcastCalls,
      classWitnesses: [],
    }
    const txPayload = subscribe
      ? await buildClaimSubscribePayload({ ...common, gate: subscribe.gate })
      : await buildClaimSponsorPayload(common)

    const { operationId, onTxHash } = attempt
    const { receipt } = await wallet.sendTx(txPayload, {
      ...(operationId ? { operationId } : {}),
      ...(onTxHash ? { onTxHash: (txHash: string) => onTxHash(txHash, tokens) } : {}),
      from: NO_FROM,
      sendMessagesAs: address,
      additionalScopes: [address],
      fee: claimFpcSponsoredFee(policy, common.innerCalls),
    })
    return receipt.txHash.toString()
  }
}
