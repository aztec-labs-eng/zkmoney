import { Network } from "@obsidion/core/constants"

// Leaf module (no expo/* or SDK-barrel imports) so modules like the passkey RP
// selection — and their tests — can read the active network without pulling
// config.ts's native dependencies.

// Normalize the free-form EXPO_PUBLIC_NETWORK once. Absent/empty → testnet (the
// historical default); an unknown explicit value throws rather than silently
// resolving to bogus/testnet config, so a typo'd "mainnet" can't ship a
// mainnet-intended binary pointed at testnet.
function resolveNetwork(raw: string | undefined): Network {
  if (!raw) return Network.TESTNET
  if ((Object.values(Network) as string[]).includes(raw)) return raw as Network
  throw new Error(
    `EXPO_PUBLIC_NETWORK="${raw}" is not a valid network ` +
      `(expected ${Object.values(Network).join(", ")}). Failing fast so a typo cannot ` +
      `silently ship a misconfigured binary.`,
  )
}

export const NETWORK: Network = resolveNetwork(process.env.EXPO_PUBLIC_NETWORK)
