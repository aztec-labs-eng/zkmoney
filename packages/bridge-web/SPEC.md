# bridge.zk.money — spec

One page. A bar in the middle, a wheel of chains under it, one button. The user picks the chain they are on, types an amount and their zk.money tag, and the page moves USDC, USDT or DAI from that chain onto Ethereum, straight into a fresh zk.money deposit address. Nothing else lives on the page.

## What a zk.money deposit is

A deposit is a plain ERC-20 transfer of USDC, USDT or DAI **on Ethereum** to a single-use deposit address (a SIPA). The wallet shows one on its deposit screen; a sender can also resolve one from a tag through the on-chain `Resolver` (ENSIP-10 + CCIP-Read, `<tag>.zk.money`). A relayer sweeps the address into the Oxide Portal and the funds appear in the wallet a few minutes later. See `docs/bridge/sipa-deposits.md` and the user doc `packages/desktop-download-web/content/deposit.md`.

Rules that shape the page:

| Rule | Source | Effect on the page |
| --- | --- | --- |
| Only USDC, USDT, DAI on Ethereum | deposit.md | Destination token is always one of the three, on chain 1. |
| Each deposit below $2,500 | deposit.md | Amount is capped at $2,500 after bridge fees. |
| Deposit fee $0.35 off the top | deposit.md | Shown in the fee line; amounts near the fee are rejected. |
| One address per deposit, never reuse | sipa-deposits.md | The page resolves a fresh address right before sending and never caches one. |
| USDC/USDT are swapped to DAI on entry | deposit.md | Noted in the fee line, not something the page controls. |

## Routes

The destination is fixed: the token on Ethereum, recipient = the deposit address. Two rails, both first party.

| Source | Token | Rail | Why |
| --- | --- | --- | --- |
| Ethereum | USDC, USDT, DAI | Direct ERC-20 `transfer` | Already on L1. No bridge, just the deposit itself. |
| Any CCTP V2 chain | USDC | **CCTP V2** `depositForBurnWithHook`, Fast Transfer, Forwarding Service hook | Native burn-and-mint, no third party holds funds. Circle's Forwarding Service relays the mint on Ethereum, so the user needs no ETH. `mintRecipient` is the deposit address. |

CCTP carries USDC only. The brief listed USDT and DAI as well; off Ethereum the page offers USDC alone rather than add a second bridge, because zk.money swaps USDC to DAI on entry anyway, so nothing is lost. A source-side swap into USDC before the burn can be added later if demand shows up.

Why a CCTP mint at a deposit address counts as a deposit: the relayer sweeps on balance. The wallet broadcasts the sweep for the manifest token and the relayer copies it for each token it accepts (`sipaGateway.ts`, OX-1877), and `sipaFundingTokens` lists USDC among the mainnet funding tokens. A mint is an ERC-20 balance increase like any transfer.

### CCTP V2 details

- `TokenMessengerV2` is `0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d` on every EVM chain listed. Ethereum is domain `0`.
- Fee quote: `GET https://iris-api.circle.com/v2/burn/USDC/fees/{srcDomain}/0?forward=true`. `maxFee = ceil(amount × minimumFee bps) + forwardFee.med` for the `finalityThreshold = 1000` entry. Quote right before sending; it moves.
- `hookData` is the static 32-byte `cctp-forward` request (`0x636374702d666f7277617264` + zero padding). `destinationCaller` is zero so anyone may mint. `minFinalityThreshold = 1000` (Fast).
- Status: `GET https://iris-api.circle.com/v2/messages/{srcDomain}?transactionHash={hash}` until `status = complete`.
- What lands is `amount − actual fee`, which is ≤ `maxFee`; the page shows the lower bound.

## Resolving the destination

The destination field accepts either:

1. A **tag** (`alice`, `@alice`, `alice.zk.money`). The page normalizes it to `alice.zk.money` and reads `resolve(dnsEncode(name), addr(namehash(name)))` on the mainnet `Resolver` with viem, which performs the CCIP-Read round trip and the on-chain proof check. A zero address is an error. The Resolver address comes from the published profile `cdn.zk.money/profiles/v5/current.json` → its `oxide.manifestUrl` and `oxide.portal` → that portal's `sipaResolver` in the manifest. Both documents are public and CORS-open; `VITE_SIPA_RESOLVER` overrides for previews.
2. An **Ethereum address** pasted from the wallet's deposit screen. Taken as is.

Resolution happens when the user presses the button, not while typing, so each deposit gets a fresh address and the gateway sees as little as possible.

## Page

Dark, Sen, the web-ds tokens. Centered column, max 640px.

```
                      zk.money  bridge

   ┌──────────────────────────────────────────────────────┐
   │  [ 250 ]  [USDC ▾]   →   [ alice             ]        │
   └──────────────────────────────────────────────────────┘

        ◦  Base   ●Arbitrum●   OP   Polygon  ◦      ← wheel, snap-scroll, selected in the middle

                 [  Bridge to zk.money  ]

   ≈ 249.65 USDC lands on Ethereum · fee ≈ $0.35 bridge + $0.35 deposit · ~1 min
```

- The wheel is a horizontal scroll-snap strip; the item nearest the center is selected. Keyboard: arrows move, Enter picks. Ethereum sits in the wheel too; picking it turns the button into "Deposit" and the rail into a direct transfer.
- Token pill lists only tokens the selected chain can send to Ethereum via a rail above.
- Button states: Connect wallet → Switch to <chain> → Approve <token> → Bridge to zk.money → progress.
- After send the bar collapses into a status card: source tx link, "Circle attested / Across filled", "Landed on Ethereum", then "Open zk.money" linking to `wallet.zk.money`.
- No analytics in v1. No server. Static Vite build on Vercel, like paylink-web.

## Not in v1

- Solana and other non-EVM sources (CCTP supports them; wallet plumbing differs).
- Fiat and on-ramps (Bridge IBAN work is separate).
- A deposit-progress view inside zk.money itself; the wallet's activity list already shows the deposit from `broadcast` onward.

## Open questions for the team

1. ~~Resolver reachability from a third-party page.~~ Verified: the gateway, the profile CDN and the manifest CDN all answer with `access-control-allow-origin: *`, and a resolve from a plain viem client completes the CCIP round trip.
2. **Minimum amount.** The deposit fee is $0.35 and bridge fees are $0.05–$0.50. Suggest a $5 floor in copy.
3. **Slow source chains.** A CCTP Fast Transfer lands in about a minute, but a chain without fast finality falls back to Standard and can take longer; confirm with Oxide how long a resolved deposit address stays watched.
4. **Domain**: the brief says `bridge.zkmoney.xyz`; the other pages live under `*.zk.money`. The code assumes `bridge.zk.money` and treats every other host as staging-equivalent, as paylink-web does.
