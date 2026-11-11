import {
  defaultMessagingSecretStrategy,
  type ExecutionHooks,
  type ResolveMessagingSecretStrategy,
} from "@aztec-labs/pxe/config"

/**
 * PXE's default strategy, except that only a send from an account to itself takes the recipient's
 * tagging key. A send to another account in the same PXE is not a self-send (aztec-node#602).
 */
export const selfSendOnlyStrategy: ResolveMessagingSecretStrategy = async (request) =>
  defaultMessagingSecretStrategy({
    deliveryMode: request.deliveryMode,
    recipientTskAvailable:
      request.recipientTskAvailable && request.recipient.equals(request.sender),
  })

/** The wallet's PXE hooks under the caller's: a hook the caller sets wins. */
export function withWalletHooks<O extends { hooks?: ExecutionHooks }>(options: O): O {
  return {
    ...options,
    hooks: { resolveMessagingSecretStrategy: selfSendOnlyStrategy, ...options.hooks },
  }
}
