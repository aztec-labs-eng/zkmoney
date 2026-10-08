# Address to name

Eight-second zk.money campaign video with a dedicated 1080 × 1350 feed composition and a 1920 × 1080 landscape composition, both at 60 fps.

The story opens with “Share your name” and `you.zk.money`. At 2.15 seconds, the headline becomes “Not your balance”; fictional example values soften into dots beginning at 2.6 seconds. By 5 seconds, “Your money. Private on Aztec.” and the launch URL are fully visible, holding for the final three seconds. The name remains readable throughout. Tags are public identifiers; the privacy claim concerns payments within Aztec, not historical Ethereum activity.

The design uses the wallet's Sen font, purple and blue palette, restrained atmospheric gradients, and a single synthesized transition tone. All communication works with sound off. This is a conceptual brand animation, not a recording of the wallet interface. The example tag is not an availability claim.

Render from the repository root:

```sh
node tutorials/address-to-name/render.mjs
node tutorials/address-to-name/render.mjs --landscape
```

Add `--stills` for review frames without video encoding. Outputs are `feed-8s.mp4`, `landscape-8s.mp4`, corresponding smaller previews and posters, and review frames under `shots/`.
