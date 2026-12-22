# zkmoney CLI

The `zkmoney` command lets you check your balance, send money and manage paylinks from a terminal.

The CLI is experimental and uses mainnet by default, so its commands move real money.

## Install

You need macOS or Linux (x64 or arm64), Node.js 22 or later and a signed-in [GitHub CLI](https://cli.github.com/).

```sh
gh release download -R aztec-labs-eng/zkmoney-cli -p install.sh -O - | sh
```

The installer checks the release archive against `SHA256SUMS` and puts the command in `~/.local/bin`. If your shell can't find `zkmoney`, add that directory to your `PATH`. Run the installer again to update.

## Get started

Run `zkmoney --help` to see the commands in your installed version. For help with one command, try `zkmoney account --help`.

Before you connect, [set up your network](https://github.com/aztec-labs-eng/zkmoney-cli/blob/main/SKILL.md#networks). You'll need an Aztec node key and an Ethereum RPC endpoint that can read older logs.
