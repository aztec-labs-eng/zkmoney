# One link. Their choice.

A 28-second illustrated product film about sending anyone a paylink and letting the recipient choose Ethereum or a new zk.money account. 1920×1080, 16:9, 60 fps; H.264 with AAC stereo. Designed to read with sound off, with a restrained synthesized pad and transition accents.

| Time | Story |
| --- | --- |
| 0–4 | Send money. Just share a link. |
| 4–8 | Share in a message, email, or QR code; no recipient wallet address needed to send. |
| 8–12 | One payment link branches into Ethereum and zk.money. |
| 12–17 | Claim directly to an Ethereum L1 address without a zk.money account. |
| 17–23 | Create a zk.money account and receive the payment there. |
| 23–28 | One link. Their choice. Send anyone a paylink. |

## Sources and scope

The supplied “What is a paylink?” screenshot anchors the narrative. Current behavior is checked against `docs/paylink/paylinks.md`, particularly “Web withdrawals to Ethereum” and the voucher rail, and `packages/web-wallet/src/features/paylink/PaylinkVisitorScreen.tsx`. Direct accountless Ethereum claims require an available sponsorship voucher; fees apply. The Ethereum scene states that condition. The film makes no instant Ethereum settlement claim.

This is motion-design illustration, not a recording of wallet interaction or proof of a completed payment. The on-screen label identifies the illustrated flow and condensed timing. All values use `$....`; no real address, tag, payment link, or funds appear. No accounts, network transactions, or analytics events are created.

Sen and the icon geometry come from the repository: `packages/web-wallet/public/fonts/Sen-VariableFont.ttf` and `packages/design-system/src/components/Icon.tsx`. The palette and glass treatment follow the existing brand ident. The soundtrack is locally synthesized and has no external samples.

## Rebuild

```sh
node tutorials/one-link-two-ways/render.mjs --stills
node tutorials/one-link-two-ways/render.mjs
```

The renderer uses the existing Playwright capture support and ffmpeg helpers. `film.html` owns the deterministic animation; `audio.mjs` owns the music. The master is `one-link-two-ways.mp4`, the review copy is `preview.mp4`, and the cover is `poster.png`. Review frames and stream metadata are in `shots/`.
