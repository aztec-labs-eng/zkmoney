# @obsidion/kohaku-plugin

A spike: zk.money as a privacy plugin for the Ethereum Foundation's
[Kohaku SDK](https://github.com/ethereum/kohaku). It covers shield, balance, private transfer and
unshield. Name registration is out of scope. The findings are in
[internal-docs/proposals/kohaku-plugin.md](../../internal-docs/proposals/kohaku-plugin.md).

`createZkMoneyPlugin(host, params)` returns a Kohaku `PluginInstance`. The wallet chooses the
account and who pays for its L2 txs:

- `params.account` opens the account. `passkeyAccount(prompt, passkey)` opens an existing zk.money
  account with its passkey; a browser host passes `windowPasskeyPrompt(rpId)` as the prompt, because
  Kohaku's host has no signer. `keystoreAccount(host.keystore, { index })` derives the signing key
  and the master secret under `m/31339'/1'/{index}'` and signs with no prompt. Any other Aztec
  account contract works too: a source returns its contract, secret key, salt, simulation stub and
  deposit secret, and the plugin deploys it on first use. `schnorrKeystoreAccount(host.keystore)` is
  a Schnorr account derived under `m/31339'/2'/{index}'`.
- `params.sponsorship` pays for the account's L2 txs. `claimFpcSponsorship()` is zk.money's
  ClaimFPC, for an account with a zk.money name. An account without a name brings an Aztec fee
  payment method, such as `sponsoredFpcSponsorship()` on testnet.
- `params.enclaveUrl` overrides the TEE fleet that co-signs transfers and unshields. It defaults to
  the pinned deployment's.

The instance:

- `instanceId()` is the account's Aztec address.
- `balance(assets?)` syncs the PXE, claims swept SIPA deposits into it, and reads the private
  balance of each row of the pinned deployment table.
- `prepareShield(asset, to?)` returns an ERC-20 transfer to a SIPA deposit address. With no `to`, or
  the account's own address, the account derives its own address and announces it on L2 through its
  sponsorship. A zk.money name resolves through the deployment's resolver. Oxide's relayer sweeps
  the deposit into the recipient's balance.
- `prepareTransfer(asset, to)` proves a TEE-attested private transfer to an Aztec address, or to the
  account a zk.money name is registered to, and returns it as a private operation. The account signs
  once.
- `prepareUnshield(asset, to)` proves a TEE-attested Oxide withdrawal of the pinned bridge's token
  and returns it as a private operation. The account signs once. Oxide's relayer releases it on L1.
- `createZkMoneyBroadcaster` sends a private operation to an Aztec node.

Shield and unshield also cross chains through Across, on the routes the profile's features document
lists (mainnet only). An asset with a `chainId` other than Ethereum's is on another chain:
`prepareShield({ asset: { __type: "erc20", contract, chainId }, amount, depositor })` returns the
approval and the Across deposit to sign on that chain, landing on the deposit address on Ethereum.
`prepareUnshield({ asset: { __type: "erc20", contract, chainId }, amount }, to)` burns `amount` DAI
into an Across escrow that swaps it and bridges it to `to` on that chain.

The plugin reaches outside only through the host: `host.network.fetch` for HTTP, `host.provider` for
L1 reads and `host.storage` for the PXE store (`KohakuKvStore`). Its prover loads bb.js's proving
key (CRS) through `host.network.fetch` too.

## Commands

```shell
pnpm test          # Unit tests; any global fetch fails them
pnpm test:live live/mainnet.live.test.ts  # Boots the plugin on zk.money's mainnet profile; reads AZTEC_NODE_API_KEY and ETH_RPC_URL when set
pnpm test:live live/testnet.live.test.ts  # Shields and unshields on testnet with an account that has no name; see the suite's header for its inputs
pnpm test:live live/crossChain.live.test.ts  # Prices a bridge-in from Base and a bridge-out to Arbitrum on mainnet, moving no money
pnpm measure:bundle  # Builds the browser entry and reports its size by kind
pnpm demo          # A browser wallet page that hosts the plugin on testnet; see below
```

## Browser demo

`pnpm demo` serves [`demo/`](demo/), a page that hosts the plugin the way a Kohaku wallet does: a
`MnemonicKeystore` in the page, the plugin's storage in IndexedDB, and Kohaku's viem provider for
Sepolia. It opens a keystore account with no name, paid for by SponsoredFPC, and runs deposit, send
and withdraw on zk.money's testnet. A panel counts the requests that go through the host and the
ones that go around it. The dev server holds what a wallet keeps off the page: it relays the Aztec
node with `STAGING_AZTEC_NODE_API_KEY` and Sepolia with `ALCHEMY_API_KEY` (or `SEPOLIA_RPC_URL`),
and a test wallet signs the deposit's L1 transaction with the key in `KOHAKU_SEPOLIA_KEY_FILE`.
