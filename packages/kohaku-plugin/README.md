# @obsidion/kohaku-plugin

A spike: zk.money as a privacy plugin for the Ethereum Foundation's [Kohaku SDK](https://github.com/ethereum/kohaku). It covers shield, balance and unshield. Private transfers and account onboarding are out of scope. The findings are in [docs/proposals/kohaku-plugin.md](../../docs/proposals/kohaku-plugin.md).

`createZkMoneyPlugin(host, params)` returns a Kohaku `PluginInstance`:

- `instanceId()` is the account's Aztec address. The first call prompts the passkey once, for the PRF output the account's master secret derives from.
- `balance(assets?)` syncs the PXE, claims swept SIPA deposits into it, and reads the private balance of each row of the pinned deployment table.
- `prepareShield(asset, to?)` returns an ERC-20 transfer to a SIPA deposit address that the resolver issues for the recipient's zk.money name. Oxide's relayer sweeps it into the recipient's balance.
- `prepareUnshield(asset, to)` proves a sponsored Oxide withdrawal in DAI and returns it as a private operation. The passkey prompts once, for the signature. `createZkMoneyBroadcaster` sends it to an Aztec node, and Oxide's relayer releases it on L1.

The plugin reaches outside only through the host: `host.network.fetch` for HTTP, `host.provider` for L1 reads and `host.storage` for the PXE store (`KohakuKvStore`). Kohaku's host has no signer, so the passkey ceremony comes in through `params.prompt`; a browser host passes `windowPasskeyPrompt(rpId)`.

## Commands

```shell
pnpm test          # Unit tests; any global fetch fails them
pnpm test:live     # Boots the plugin on zk.money's mainnet profile; reads AZTEC_NODE_API_KEY and ETH_RPC_URL when set
pnpm measure:bundle  # Builds the browser entry and reports its size by kind
```
