/**
 * Builds the card flows over a signed-in session: the account and the token of the session, its passkey signer and
 * TEE signer, and the Card System's three services. It is the one place where the card engine meets the session.
 *
 * A script drives the flows through `openCardKit(session, env)`: see `CARD-NOTES.md` for a guide.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { RAIL_REGISTERED, nextOperationId, VaultService, type VaultNetwork } from "@obsidion/sdk"
import {
  accountKitOf,
  createCardFlows,
  createCardService,
  noteSubscribed,
  signAccountProof,
  WalletError,
  type CardEndpoints,
  type CardFlows,
  type CardService,
  type IdentityVerifier,
  type Page,
  type Session,
  type SponsorParts,
  type VaultChain,
} from "@obsidion/front-core/headless"
import { runOperation, type OperationHandle } from "../../operations/operations"
import { flowCancelled } from "../../operations/flowCancelled"

/** A session that has an account, and its secret: the card flows derive the Vault keys from the secret. */
export type CardSession = Session &
  SponsorParts & { page: Page; auth: { getSecretKey(): Promise<Fr | undefined> } }

/** The values a build gives the card flows. */
export interface CardEnv {
  endpoints: CardEndpoints
  /** The program's contracts and the Vault limit. The token is the session's token. */
  network: Omit<VaultNetwork, "token">
  fetch: (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string },
  ) => Promise<{ status: number; text(): Promise<string> }>
  verifier: IdentityVerifier
  /**
   * The provider's public key (PEM, SPKI) that the browser encrypts its card-secrets session key to. The Card API has no
   * route that serves it, so the build gives it (open item in `CARD-NOTES.md`).
   */
  providerPublicKey: string
}

/** The Vault calls of the user's wallet. A suite passes its fake. */
export type VaultCalls = Pick<
  VaultService,
  | "predict"
  | "exists"
  | "register"
  | "deploy"
  | "claim"
  | "initProfile"
  | "requestExit"
  | "recover"
  | "withdraw"
  | "completeExit"
  | "readSlots"
>

/** The sdk calls that the kit makes, which its tests replace. */
export interface CardRails {
  vaultCalls(
    wallet: ConstructorParameters<typeof VaultService>[0],
    teeSigner: ConstructorParameters<typeof VaultService>[1],
    deps: ConstructorParameters<typeof VaultService>[2],
  ): VaultCalls
}

const RAILS: CardRails = {
  vaultCalls: (wallet, signer, deps) => new VaultService(wallet, signer, deps),
}

/** How long an account proof lives: well inside the server's 10 minute limit. */
const PROOF_LIFE_SECONDS = 300n

export interface CardKit {
  service: CardService
  providerPublicKey: string
  /** The flows, with each token move recorded as the Operation `op` when one is given. */
  flowsFor(op?: OperationHandle): CardFlows
  /** Runs `run` as one user Operation, behind the prover's single-flight gate. */
  operate<T>(
    summary: string,
    run: (flows: CardFlows, op: OperationHandle) => Promise<T>,
  ): Promise<T>
}

export async function openCardKit(
  session: CardSession,
  env: CardEnv,
  signal?: AbortSignal,
  rails: CardRails = RAILS,
): Promise<CardKit> {
  const kit = await accountKitOf(session, signal)
  const { account, tokenService } = kit
  const msk = await session.auth.getSecretKey()
  if (!msk) throw new WalletError("account.unlockWithPasskey")
  const teeSigner = await session.teeSigner.ready(signal)
  const token = (await tokenService.getTokenContract()).address
  const vaults = rails.vaultCalls(kit.wallet, teeSigner, {
    account,
    tokenService,
    network: { ...env.network, token },
  })
  const proofAccount = {
    secretKey: msk,
    partialAddress: account.getCompleteAddress().partialAddress,
  }
  const service = createCardService({
    endpoints: env.endpoints,
    fetch: env.fetch,
    proof: async () => {
      const expiry = BigInt(Math.floor(session.page.now() / 1000)) + PROOF_LIFE_SECONDS
      return signAccountProof(proofAccount, Fr.random(), expiry)
    },
  })

  const chainFor = (op?: OperationHandle): VaultChain => {
    const options = { onTxHash: op ? (hash: string) => void op.sent(hash) : undefined }
    return {
      predict: (keys) => vaults.predict(keys),
      exists: (address) => vaults.exists(address),
      register: (instance, keys) => vaults.register(instance, keys),
      deploy: (keys) => vaults.deploy(keys, options),
      claim: (vault, controller, signature) => vaults.claim(vault, controller, signature, options),
      initProfile: (vault, salt, profile) => vaults.initProfile(vault, salt, profile, options),
      requestExit: (vault, salt, exit) => vaults.requestExit(vault, salt, exit, options),
      recover: (vault, controller, nonce, signature) =>
        vaults.recover(vault, controller, nonce, signature, options),
      withdraw: (vault, salt, cosignature) => vaults.withdraw(vault, salt, cosignature, options),
      completeExit: (vault, salt, exit, chunks) =>
        vaults.completeExit(vault, salt, exit, chunks, options),
      readSlots: (vault) => vaults.readSlots(vault),
      async maxNoteAmount() {
        const immutables = await session.page.chain.tokenImmutablesOf(token.toString()).read()
        return immutables.maxNoteAmount
      },
      // The existing sponsored private transfer, from the user to the Vault address (one transaction).
      async fund(vault: AztecAddress, amount: bigint) {
        const deps = { ...kit, session }
        const sponsor = await session.page.sponsors.context(deps, RAIL_REGISTERED)
        const result = await tokenService.sendTokenSponsored(vault, amount.toString(), sponsor, {
          useRawAmount: true,
          resolveSpendMetadata: await account.makeSpendMetadataResolver(),
          userAccount: account,
          operationId: op?.operationId,
          onTxHash: op ? op.sent : undefined,
        })
        if (sponsor.subscribe) noteSubscribed(deps, sponsor.fpcAddress, sponsor.railId)
        session.oweFpcRefuel({ address: sponsor.fpcAddress, artifact: sponsor.fpcArtifact })
        return { txHash: result.txHash }
      },
    }
  }

  const flowsFor = (op?: OperationHandle) =>
    createCardFlows({
      chain: chainFor(op),
      service,
      msk,
      account: { address: account.getAddress(), proof: proofAccount },
      verifier: env.verifier,
      now: session.page.now,
    })

  return {
    service,
    providerPublicKey: env.providerPublicKey,
    flowsFor,
    operate: (summary, run) =>
      runOperation(
        session,
        flowCancelled(session.page.platform),
        { operationId: nextOperationId("send"), flow: "send", summary },
        (op) => run(flowsFor(op), op),
      ),
  }
}
