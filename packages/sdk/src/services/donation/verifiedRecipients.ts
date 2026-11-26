// The donation recipients zk.money has verified, by checksummed address. A link to one shows this
// title and terms, whatever its URL says; a link to any other address shows as unverified.
// Adding one is a reviewed change: confirm the address with the organisation first.

export const VERIFIED_DONATION_RECIPIENTS: Readonly<
  Record<string, { title: string; terms?: string }>
> = {
  // SEAL (Security Alliance): its 3-of-5 Safe on Ethereum.
  "0x12f61AB980C463C3eCf53fAD0611eA385d15B866": {
    title: "SEAL",
    terms:
      "https://initiatives.thedao.fund/donation-terms/v/7c41b4486acaf5f29d39c39138a5cd91d16560128e70426b860750244903dbad",
  },
}
