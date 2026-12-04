/** Proposed: Add money's words on a test build, so nobody sends real money to a test address. */
export const copy = {
  /** The test network a test build's page runs on, named where Ethereum would be. */
  testNetworks: { testnet: "Sepolia", sandbox: "Local test network" },
  /** `{symbol}` is the token's symbol. A test build's tokens are worth nothing. */
  testToken: "test {symbol}",
  testTokenTitle: "Test {symbol}",
  /** `{network}` is the test network's name. */
  testWarning: {
    title: "This is a test version of zk.money",
    body: "Send only test tokens on {network}. Real money sent here can't be recovered.",
  },
}
