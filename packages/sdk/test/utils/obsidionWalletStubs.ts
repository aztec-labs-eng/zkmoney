import { Fr } from "@aztec/foundation/curves/bn254"
import { FunctionSelector } from "@aztec/stdlib/abi"
import { Gas, GasFees, GasSettings } from "@aztec/stdlib/gas"
import { HashedValues } from "@aztec/stdlib/tx"
import { vi } from "vitest"

/** Node-advertised per-tx gas admission limits for wallet unit-test stubs. */
export const STUB_TXS_LIMITS_GAS = { daGas: 500_000, l2Gas: 500_000 }

/** Minimal `getNodeInfo()` payload for obsidion-wallet unit tests. */
export function stubNodeInfo(overrides?: Partial<{ l1ChainId: number; rollupVersion: number }>) {
  return {
    l1ChainId: overrides?.l1ChainId ?? 31337,
    rollupVersion: overrides?.rollupVersion ?? 1,
    txsLimits: { gas: STUB_TXS_LIMITS_GAS },
  }
}

/** v5 `GasSettings.fallback` requires explicit `gasLimits`. */
export function stubGasSettingsFallback(overrides?: {
  maxFeesPerGas?: GasFees
  gasLimits?: Gas
}) {
  return GasSettings.fallback({
    gasLimits: overrides?.gasLimits ?? Gas.from(STUB_TXS_LIMITS_GAS),
    maxFeesPerGas: overrides?.maxFeesPerGas ?? GasFees.empty(),
  })
}

/**
 * `buildCancelTxRequest` hashes args/selectors via bb.js native backend.
 * Unit tests stub those calls so proveCancel tests stay sandbox-free.
 */
export function installCancelBuildCryptoStubs() {
  vi.spyOn(FunctionSelector, "fromNameAndParameters").mockResolvedValue(
    FunctionSelector.fromField(new Fr(0xc0ffee01n)),
  )
  vi.spyOn(HashedValues, "fromArgs").mockImplementation(async (args) => {
    return new HashedValues(args, new Fr(BigInt(args.length) + 0xbeefn))
  })
}
