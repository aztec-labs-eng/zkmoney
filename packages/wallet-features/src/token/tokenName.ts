import copy from "./tokenName.copy"

const NAMES: Readonly<Record<string, string>> = copy

export const tokenName = (symbol: string): string => NAMES[symbol] ?? symbol
