# Close the diary

A 34-second concept film for the zk.money public-diary post. The X edition is `close-the-diary-x.mp4` (1920×1080, 16:9, 60 fps, H.264 High, stereo AAC), with `preview-x.mp4` (1280×720) and `poster-x.png`. The earlier 4:5 edition remains available as `close-the-diary.mp4`.

## Story

| Time | Beat |
| --- | --- |
| 0–3.5 | Public-diary hook with a perspective-rendered ledger |
| 3.5–8.5 | Three animated public receipts: balance, amount, recipient |
| 8.5–11 | Copies of the ledger show persistent public history |
| 11–15 | The textured diary cover folds shut into the branded private chapter |
| 15–23 | Staged boundary diagram and the withdrawal-identity distinction |
| 23–28 | Real demo wallet, with a larger device reveal |
| 28–34 | “Your money. Private”, tag CTA, and privacy documentation |


The film is conceptual motion design, not a transaction recording. Illustrative Ethereum data is fictional; the wallet still comes from `tutorials/onboard-fund-paylink/shots-mobile/07-home.jpg`. No accounts, transfers, services, analytics, or external publishing were involved. One continuous electronic music bed runs under the full film with a musical resolution and a gentle fade at the end. There are no separate transaction-click effects or spliced music sections. The opening uses the design system’s #A000FF → #0099FF gradient in ambient backgrounds, typography, ledger outlines, and dividers. The closing headline reads “Your money. Private”.

The boundary scene distinguishes transaction visibility from identity: Ethereum sees a withdrawal, but an address need not identify its owner. This does not promise anonymity from a fresh address; amounts, timing, and address associations can provide clues.

The privacy boundary follows https://docs.zk.money/docs/privacy, checked during concept development. The video does not claim that existing Ethereum history disappears or that all activity after a deposit is private. Tags, address bindings, and operational metadata have additional visibility described in the linked documentation; this is a high-level introduction, not a complete trust-model explanation.

## Rebuild

Run `node tutorials/close-the-diary/render.mjs` from the repository root. It uses the existing Playwright loader, ffmpeg helpers, and `tutorials/main-character/music.mjs`. `film.html` owns deterministic canvas animation; screenshots are sampled at explicit frame times rather than wall-clock timing. It reads the wallet's Sen font from `packages/web-wallet/public/fonts`. Transient files live in `.frames/`; representative review frames and output metadata live in `shots/`.

Use `node tutorials/close-the-diary/render.mjs --stills` for layout review without encoding the film. The renderer samples nine review points, including the moving cover. The diary uses projected textures with overlapping triangle clips to avoid visible mesh seams. The source palette is `packages/design-system/src/styles/styles.css`, including Sen, `--purple-500`, `--blue-500`, and dark surfaces.

## X edition

Run `node tutorials/close-the-diary/render.mjs --x`; add `--stills` for layout review. `x-layout.js` recomposes each scene for landscape without cropping the portrait frames. The private panel occupies approximately two-thirds of the diagram width, with an enlarged PRIVATE heading and secondary public deposit/withdrawal cards. Privacy receives additional emphasis in the wallet reveal and closing headline. The 1920×1080 dimensions follow the 16:9 recommendation at https://help.x.com/en/business-and-advertising/creative-ad-specifications. Output metadata is recorded in `shots/build-x.json`.
