# Say no more.

A 58-second product promo told as a text thread between a kid and their mom. The kid is coming home for the weekend and is broke; Mom builds a $100 paylink in the real wallet, drops it in the chat, and the kid taps Accept. Two phones sit side by side: the chat on the kid's phone is an original animated UI, the wallet on both phones is the real product, captured frame by frame.

Watch `preview-1080p.mp4`; `say-no-more.mp4` is the 3840×2160, 60 fps master (H.264 High, AAC 48 kHz stereo). `poster.png` is the cover.

## Story

| Time | Beat |
| --- | --- |
| 0–3 | Title: the zk.money tile, "Say no more.", "A paylink story." |
| 3–14 | The thread. "coming home this weekend" → "i have $4.12 and half a granola bar" → "say no more" → "just send me a paylink". |
| 14–30 | Mom's phone: Send → Send via paylink → $100 and the note → expiry → review ("Recipient: No account needed") → Create paylink → passkey (sped up) → Copy paylink → Copied! |
| 30–35 | The paylink card lands in the chat. "wait do i need to sign up for something" → "just tap it". |
| 35–43 | The kid's phone becomes the wallet: Claim your payment → Accept → claiming (sped up) → Home shows "Received via paylink +$100.00". Coins. |
| 43–47 | "got it!! love you" → "text me when you're on the train". |
| 47–52 | "Meanwhile, on the public chain…": amount, note and recipient shown as dots, with the deposit/withdrawal caveat and the privacy docs link. |
| 52–58 | Outro: "Say no more." · Send funds to anyone. All they need is the link. · launch.zk.money |

## Sources and capture honesty

Both wallet sides are fresh tier 1 captures from `capture.mjs` on the ui-capture demo server: `?demo=funded` fixtures, `flowFixture=success` for the signing hand-off, `flowEntry=visitor` for the deterministic paylink fragment, and `balanceFixture` so the balances add up ($250 before the send; $110 after the claim, because the fixture claim credits the feed but never moves the balance). No real account, passkey, chain or service is touched; `shots-mom/report.json` and `shots-kid/report.json` record the network guard verdict. The $100 amount and the note "Dinner and groceries for the weekend, including the train tickets home." are what the receiver-side fixture hard-codes for the visitor link, so the sender side types exactly that and the two phones agree.

The chat, the paylink card in it, and the copy are illustration. Every wallet tap the film shows is a real click the capture performed; tap rings and click sounds sit on the recorded click positions and times, keystroke ticks on the recorded keystrokes. The passkey wait and the claim wait carry a "SPED UP" badge. A persistent footer identifies the footage as a product demo with fictional funds and simulated outcomes.

The privacy beat follows https://docs.zk.money/docs/privacy and the framing of `close-the-diary`: payments between zk.money users are private; deposits to and withdrawals from Ethereum are public. It makes no claim about existing Ethereum history.

## Rebuild

From the repository root, with built web deps, Playwright Chromium and ffmpeg:

```sh
node tutorials/say-no-more/capture.mjs          # both captures → .frames-mom/, shots-mom/, .frames-kid/, shots-kid/
for v in mom kid; do mkdir -p tutorials/say-no-more/.frames-$v/small; ffmpeg -framerate 1 -i tutorials/say-no-more/.frames-$v/f%05d.jpg -vf scale=780:-2 -q:v 2 -start_number 0 tutorials/say-no-more/.frames-$v/small/f%05d.jpg; done
node tutorials/say-no-more/film.mjs --stills 6.5,24,40.5   # layout review into review/
node tutorials/say-no-more/film.mjs --fast      # 1080p30 review render (preview-fast.mp4)
node tutorials/say-no-more/film.mjs             # 4K60 master, preview-1080p.mp4, poster.png, review/ frames, shots/build.json
```

`spec.js` owns the story: chat lines and times, copy cards, the two clip lists that map capture beats onto film time, coins, the chain and outro cards. `page.js` lays every frame out from `t` alone (chat scroll, bubble pops, phone positions, wallet frame selection, tap rings, coin physics). `film.mjs` resolves beats, maps real click and keystroke times into the film for the soundtrack, drives Chromium through ffmpeg, and mixes audio with the kit (`_kit/lib/audio.mjs`: lofi bed, bubble pops, click blips, keystroke ticks, coin clinks) mastered to −16 LUFS.

## Cleanup

Local files only. Chromium ran against the loopback ui-capture server with external traffic blocked; no accounts, tags, paylinks, deposits or withdrawals were created, no services beyond the capture server were started, and demo mode reports analytics as disabled so nothing was emitted.
