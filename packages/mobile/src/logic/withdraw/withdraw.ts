/** An Ethereum address as pasted: 0x and 40 hex digits. `quoteWithdrawal` checks its checksum. */
export const isEthAddress = (text: string) => /^0x[0-9a-fA-F]{40}$/.test(text)

/** `0x7a3F…e21C`, as the Paper design's Send to yourself names an address. */
export const shortAddress = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`
