# @obsidion/bridge-web

`bridge.zk.money`: one page that moves USDC, USDT or DAI from another chain onto Ethereum, straight into a fresh zk.money deposit address. Pick the chain, type an amount and your tag, press the button. The design and the routing decisions are in [SPEC.md](./SPEC.md).

A zk.money deposit is an ERC-20 transfer on Ethereum to a single-use deposit address ([docs/bridge/sipa-deposits.md](../../docs/bridge/sipa-deposits.md)). This page only has to land the token there:

| From | Token | Rail |
| --- | --- | --- |
| Ethereum | USDC, USDT, DAI | direct `transfer` |
| a CCTP V2 chain | USDC | Circle CCTP V2 Fast Transfer with the Forwarding Service hook, `mintRecipient` = deposit address |

CCTP carries USDC only, and zk.money swaps USDC to DAI on entry, so off Ethereum the page offers USDC alone.

The destination is a tag (`alice`) resolved through the mainnet Resolver (ENSIP-10, CCIP-Read, proof verified on chain), or a 0x deposit address pasted from the app. Resolution happens when the button is pressed so each deposit gets a fresh address.

## Develop

```sh
cp .env.example .env    # optional; defaults work against mainnet
pnpm dev                # http://localhost:5190
pnpm test               # unit tests: CCTP args, resolution encoding, limits, chain table
pnpm typecheck
pnpm build              # dist/
```

The Resolver address is read at run time from the published zk.money profile and the oxide manifest it points at (`src/lib/deployment.ts`), the same documents the wallet boots from. `scripts/resolve-check.mjs <tag>` resolves a tag from the command line.

## Hosting

Static Vite build on Vercel, like `paylink-web`. `bridge.zk.money` opens `wallet.zk.money`; every other host (previews, localhost) opens `wallet.staging.zk.money`. The chain table, token addresses and the CCTP contract address are compiled in; fee quotes and status come from Circle's public API at run time. No server, no analytics in v1.

## Design-system

Imports `packages/design-system` CSS and the Sen font by relative path, the way `desktop-download-web` does, and declares `@obsidion/web-ds` so the package graph knows.
