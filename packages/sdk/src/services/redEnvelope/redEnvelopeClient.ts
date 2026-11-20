/**
 * The red envelope client: one envelope, rebuilt from its link, read and claimed from this wallet's PXE.
 */
import type { Fr } from "@aztec-labs/aztec.js/fields"
import { WalletError } from "@obsidion/core/errors"
import type { DoublerDeps, DoublerReadDeps } from "../doubler/doublerClient.js"
import type {
  CreatedRedEnvelope,
  RedEnvelopeClient,
  RedEnvelopeLink,
  RedEnvelopeParams,
  RedEnvelopeSendOptions,
} from "./types.js"

export async function createRedEnvelopeClient(
  _deps: DoublerReadDeps,
  _link: RedEnvelopeLink,
  _signer?: () => Promise<DoublerDeps>,
): Promise<RedEnvelopeClient> {
  await Promise.resolve()
  throw new WalletError("invariant", "the red envelope client is not built yet")
}

/** The class a new envelope runs. */
export async function redEnvelopeClassId(): Promise<Fr> {
  await Promise.resolve()
  throw new WalletError("invariant", "the red envelope class is not built yet")
}

/**
 * Opens a new envelope funded from the main account's balance, under a fresh short link, in one batch the passkey
 * approves. `save` keeps the envelope before the batch is sent.
 */
export async function createRedEnvelope(
  _deps: DoublerDeps,
  _params: RedEnvelopeParams,
  _save: (created: CreatedRedEnvelope) => Promise<void>,
  _options?: RedEnvelopeSendOptions,
): Promise<CreatedRedEnvelope & { txHash: string }> {
  await Promise.resolve()
  throw new WalletError("invariant", "the red envelope client is not built yet")
}
