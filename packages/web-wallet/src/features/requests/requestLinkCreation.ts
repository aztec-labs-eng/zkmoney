import {
  mintRequestLink,
  type MintedRequestLink,
  type MintRequestLinkArgs,
  type PaymentRequest,
} from "@obsidion/front-core"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { untilAddressPublished } from "../deposit/addressPublication"
import { getSipaDepositGateway, type DepositStage } from "../deposit/sipaGateway"
import { RegistrationPendingError } from "../onboarding/registrationRail"
import { runOperation } from "../operations/operations"
import { runUserFlow } from "../provingGate"

export interface RequestLinkStore {
  add(row: PaymentRequest): Promise<void>
}

/** Persist the fulfilled-signal join row before exposing the shareable URL. */
export async function createAndStoreRequestLink(
  input: MintRequestLinkArgs,
  store: RequestLinkStore,
): Promise<MintedRequestLink> {
  const minted = mintRequestLink(input)
  await store.add(minted.row)
  return minted
}

export async function createPublishedRequestLink(
  deps: { handle: string; obsidionWallet: ObsidionWallet; contractService: ContractService },
  input: Omit<MintRequestLinkArgs, "sipaAddress" | "now">,
  opts: { onStage: (stage: DepositStage) => void; onWaiting: () => void; signal: AbortSignal },
  store: RequestLinkStore,
): Promise<MintedRequestLink> {
  const gateway = getSipaDepositGateway()
  const { address, deferred } = await runUserFlow(async () => {
    const { address, publish } = await gateway.depositAddress(
      deps.obsidionWallet,
      deps.contractService,
      deps.handle,
      { fresh: true, onStage: opts.onStage },
    )
    if (!publish) return { address, deferred: false }
    const operationId = `request-link_${crypto.randomUUID()}`
    try {
      await runOperation({ operationId, flow: "request-link", summary: "Request link" }, () =>
        publish({ operationId }),
      )
      return { address, deferred: false }
    } catch (e) {
      if (e instanceof RegistrationPendingError) return { address, deferred: true }
      throw e
    }
  })
  if (deferred) {
    opts.onWaiting()
    await untilAddressPublished(gateway, deps.handle, address, opts.signal)
  }
  opts.signal.throwIfAborted()
  return createAndStoreRequestLink({ ...input, now: Date.now(), sipaAddress: address }, store)
}
