# How to use the command line

`zkmoney` is a command-line client for zk.money. It registers a tag, takes deposits from Ethereum,
pays tags, withdraws to Ethereum or bridges to other chains, and makes and claims payment links. It
prints plain text, for people at a shell and for agents that run one.

**The CLI is experimental and moves real funds on mainnet. Use it with amounts you can afford to
lose.** You do not need it to use zk.money on web or on desktop.

The source, releases and full command reference live in
[`aztec-labs-eng/zkmoney-cli`](https://github.com/aztec-labs-eng/zkmoney-cli).

## What you need

- macOS or Linux, x64 or arm64.
- Node.js 22 or later.
- The GitHub CLI (`gh`), signed in.
- An Aztec node API key. The Aztec v5 mainnet RPC requires one. If you do not have one, ask the
  Oxide team, or run your own Aztec RPC.
- On mainnet, an Ethereum RPC that serves historical logs. The default public one answers only
  recent blocks.

## Install

```sh
gh release download -R aztec-labs-eng/zkmoney-cli -p install.sh -O - | sh
```

The installer checks the download against the release's `SHA256SUMS`, installs to
`~/.local/share/zkmoney-cli` and links `~/.local/bin/zkmoney`. Run it again to upgrade.

## Get started

Save the node key and your Ethereum RPC once:

```sh
zkmoney config set node.apiKey <node key>
zkmoney config set l1.rpc <Ethereum RPC URL>
```

Create an account. With a security key plugged in, the account uses it, and the same passkey opens
the account in the web wallet. Without one, set `ZKMONEY_PASSPHRASE` to seal a key file, and back up
`~/.zkmoney/mainnet/account.json`:

```sh
zkmoney account init
```

Register a tag. The command prints a [deposit address](/docs/deposit) and the amount to send in DAI,
USDC or USDT. Send it in one transfer before the printed deadline. What is left after the fee
becomes your opening balance:

```sh
zkmoney register <tag>
zkmoney register status
```

Then pay and withdraw. Always pass `--idempotency-key`: a retry with the same key returns the
earlier payment instead of paying twice.

```sh
zkmoney balance
zkmoney send 1 DAI --to <tag> --idempotency-key first-send
zkmoney withdraw 1 --to 0x… --idempotency-key first-withdrawal --wait
```

The same [limits](/docs/limits) apply as in the wallet.

## Everything else

`zkmoney --help` lists every command, and `zkmoney <command> --help` its options. The full
reference, written for agents as much as for people, is
[`SKILL.md`](https://github.com/aztec-labs-eng/zkmoney-cli/blob/main/SKILL.md). The installer puts a
copy at `~/.local/share/zkmoney-cli/SKILL.md`.
