/**
 * The Invest deposit page's own words. The limit and the over-limit line are the web's
 * (wallet-features' InvestDepositSheet and DepositAddressSheet copy). The page takes the rest from
 * Add money's deposit page. `{coin}` is the coin sent, `{symbol}` the asset it shows as, and
 * `{minutes}` whole minutes.
 */
export const copy = {
  // Proposed copy, pending review: the web's lines, whose fee this page names "Deposit fee".
  wrapped: "{coin} sent to this address shows in Investments as {symbol}, less the deposit fee.",
  direct: "{coin} sent to this address shows in Investments, less the deposit fee.",
  // Proposed copy, pending review.
  title: "Deposit {coin}",
  // Proposed copy, pending review: the account renamed from Invest.
  arriving: "It’ll be in Investments in about {minutes} min.",
  // Proposed copy, pending review: the account renamed from Invest.
  added: "It’s in Investments.",
  // Proposed copy, pending review: the account renamed from Invest.
  inInvest: "In Investments",
}
