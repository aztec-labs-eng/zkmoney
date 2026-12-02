# @obsidion/kohaku-plugin

A spike: zk.money as a privacy plugin for the Ethereum Foundation's
[Kohaku SDK](https://github.com/ethereum/kohaku). It covers shield, balance and unshield. Private
transfers and name registration are out of scope. The findings are in
[docs/proposals/kohaku-plugin.md](../../docs/proposals/kohaku-plugin.md).

`createZkMoneyPlugin(host, params)` returns a Kohaku `PluginInstance`. The wallet chooses the
account and who pays for its L2 txs:

- `params.account` opens the account. `passkeyAccount(prompt, passkey)` opens an existing zk.money
  account with its passkey; a browser host passes `windowPasskeyPrompt(rpId)` as the prompt, because
  Kohaku's host has no signer. `keystoreAccount(host.keystore, { index })` derives the signing key
  and the master secret under `m/31339'/1'/{index}'` and signs with no prompt.
- `params.sponsorship` pays for the account's L2 txs. `claimFpcSponsorship()` is zk.money's
  ClaimFPC, for an account with a zk.money name. An account without a name brings an Aztec fee
  payment method, such as `sponsoredFpcSponsorship()` on testnet.
- `params.enclaveUrl` overrides the TEE fleet that co-signs an unshield. It defaults to the pinned
  deployment's.

The instance:

- `instanceId()` is the account's Aztec address.
- `balance(assets?)` syncs the PXE, claims swept SIPA deposits into it, and reads the private
  balance of each row of the pinned deployment table.
- `prepareShield(asset, to?)` returns an ERC-20 transfer to a SIPA deposit address. With no `to`, or
  the account's own address, the account derives its own address and announces it on L2 through its
  sponsorship. A zk.money name resolves through the deployment's resolver. Oxide's relayer sweeps
  the deposit into the recipient's balance.
- `prepareUnshield(asset, to)` proves a TEE-attested Oxide withdrawal of the pinned bridge's token
  and returns it as a private operation. The account signs once. `createZkMoneyBroadcaster` sends it
  to an Aztec node, and Oxide's relayer releases it on L1.

The plugin reaches outside only through the host: `host.network.fetch` for HTTP, `host.provider` for
L1 reads and `host.storage` for the PXE store (`KohakuKvStore`). The TEE client is the exception;
see the findings.

## Commands

```shell
pnpm test          # Unit tests; any global fetch fails them
pnpm test:live live/mainnet.live.test.ts  # Boots the plugin on zk.money's mainnet profile; reads AZTEC_NODE_API_KEY and ETH_RPC_URL when set
pnpm test:live live/testnet.live.test.ts  # Shields and unshields on testnet with an account that has no name; see the suite's header for its inputs
pnpm measure:bundle  # Builds the browser entry and reports its size by kind
```
