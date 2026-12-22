import { Gas, GasFees, GasSettings } from "@aztec-labs/stdlib/gas"

export const STUB_TXS_LIMITS_GAS = { daGas: 500_000, l2Gas: 500_000 }

export function stubNodeInfo(overrides?: Partial<{ l1ChainId: number; rollupVersion: number }>) {
  return {
    l1ChainId: overrides?.l1ChainId ?? 31337,
    rollupVersion: overrides?.rollupVersion ?? 1,
    txsLimits: { gas: STUB_TXS_LIMITS_GAS },
  }
}

export function stubGasSettingsFallback() {
  return GasSettings.fallback({
    gasLimits: Gas.from(STUB_TXS_LIMITS_GAS),
    maxFeesPerGas: GasFees.empty(),
  })
}
