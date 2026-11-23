export default {
  swapped: (symbol: string, settlement: string) =>
    `${symbol} is swapped to ${settlement} at the market rate, so the ${settlement} credited can differ.`,
  direct: (symbol: string) => `Each ${symbol} you send is credited as 1 ${symbol}, less the fee.`,
} as const
