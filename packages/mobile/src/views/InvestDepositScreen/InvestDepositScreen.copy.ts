/**
 * The Invest deposit page's own words. The limit and the over-limit line are the web's
 * (wallet-features' InvestDepositSheet and DepositAddressSheet copy). The page takes the rest from
 * Add money's deposit page. `{coin}` is the coin sent, `{symbol}` the asset it shows as, and
 * `{minutes}` whole minutes.
 */
export const copy = {
  // The web's line, whose fee this page names "Deposit fee".
  direct: "{coin} sent to this address shows in Investments, less the deposit fee.",
  arriving: "It’ll be in Investments in about {minutes} min.",
  added: "It’s in Investments.",
  // Proposed copy, pending review: the rest. `wrapped` is the web's line, as `direct` is.
  wrapped: "{coin} sent to this address shows in Investments as {symbol}, less the deposit fee.",
  title: "Deposit {coin}",
  inInvest: "In Investments",
}
