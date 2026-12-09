import { assertProfileUrlShape } from "@obsidion/config-client"
import { Network } from "@obsidion/core/constants"
import { WalletError } from "@obsidion/core/errors"

/**
 * A profile URL set outside the build (the desktop launcher's setting) must have the shape artifact
 * addresses derive from. Sandbox profiles are flat files and skip the rule.
 */
export function assertHostProfileUrl(url: string, network: Network): void {
  if (network === Network.SANDBOX) return
  try {
    assertProfileUrlShape(url)
  } catch (error) {
    throw new WalletError(
      "config.invalid",
      `The configuration URL set in zk.money Desktop is refused: ${(error as Error).message}`,
    )
  }
}
