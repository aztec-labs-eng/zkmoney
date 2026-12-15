/**
 * The Invest deposit page's own words. The limits, the notes and the over-limit line are the web's
 * Invest deposit sheet's (wallet-features' InvestDepositSheet and DepositAddressSheet copy). The
 * page takes the rest from Add money's deposit page. `{coin}` is the coin sent, `{symbol}` the
 * asset's symbol, `{minutes}` whole minutes, `{amount}` and `{limit}` figures.
 */
export const copy = {
  // Proposed copy, pending review.
  title: "Deposit {coin}",
  max: "Max per deposit",
  fee: "Network fee",
  arrival: "Deposit arrival time",
  arrivalMinutes: "~{minutes} minutes",
  wrapped: "{coin} sent to this address shows in Invest as {symbol}, less the network fee.",
  direct: "{coin} sent to this address shows in Invest, less the network fee.",
  arriving: "≈ {amount} is on its way to your private balance.",
  limit:
    "This deposit is over the {limit} limit, so it can't be credited as is. Recover it to an Ethereum address from Activity.",
  // Proposed copy, pending review.
  added: "It’s in Invest.",
  // Proposed copy, pending review.
  inInvest: "In Invest",
}
