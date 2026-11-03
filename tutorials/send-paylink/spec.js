export default {
  title: { text: "Send money with a paylink", sub: "Pay anyone, even without a zk.money account", dur: 3.0 },
  outro: { text: "One link, paid privately", sub: "launch.zk.money", dur: 3.2 },
  poster: "created",
  defaultZoom: 1,
  beats: {
    home: { caption: "Have funds? You can pay anyone", capPos: "bottom" },
    send: { caption: "Step 1: pick Send via paylink", capPos: "bottom" },
    form: { capPos: "bottom" },
    note: { caption: "Step 2: enter an amount and a note", capPos: "bottom" },
    expiry: { caption: "Choose how long the link stays open", capPos: "bottom" },
    review: { caption: "Step 3: review and confirm", capPos: "bottom" },
    signing: { caption: "One passkey, and the link is funded", capPos: "bottom", badge: "Sped up", speed: 3, cursor: false },
    created: { caption: "Your paylink is ready", capPos: "bottom" },
    copied: { caption: "Copy it and share it anywhere", capPos: "bottom" },
    recipient: { caption: "They open the link and accept", capPos: "bottom" },
    claiming: { caption: "The funds move privately", capPos: "bottom", badge: "Sped up", speed: 3, cursor: false },
    received: { caption: "Paid. No address was ever shared", capPos: "bottom" },
  },
  // On the phone the sheets' CTAs sit at the bottom edge; captions ride the blurred backdrop above.
  variants: {
    mobile: {
      beats: Object.fromEntries(
        ["form", "note", "expiry", "review", "signing", "created", "copied", "recipient"].map((id) => [id, { capPos: "top" }]),
      ),
    },
  },
}
