export default {
  title: { text: "A link that pays you to join", sub: "Open a paylink with no account — sign up inside it", dur: 3.0 },
  outro: { text: "One link: account + payment", sub: "Try it: open a paylink → Create account → Accept", dur: 3.2 },
  poster: "visitor",
  defaultZoom: 1,
  beats: {
    visitor: { caption: "No account? The link opens signup — payment waiting", capPos: "bottom", hold: 1.2 },
    tag: { caption: "Pick your tag right inside the link", capPos: "bottom" },
    "after-create": { caption: "Claim your tag with a small deposit", capPos: "bottom" },
    "reg-deposit": { caption: "Deposit money on L1 — DAI, USDC or USDT", capPos: "bottom" },
    funded: { caption: "Deposit in — the tag registers on-chain", capPos: "bottom", badge: "Sped up", speed: 4 },
    "landed-claim": { caption: "You land on your wallet — the payment is waiting", capPos: "bottom" },
    claiming: { caption: "Accept claims it into your account", capPos: "bottom", badge: "Sped up", speed: 3, cursor: false },
    home: { caption: "Account created, payment received — one link did both", capPos: "bottom", hold: 1.2 },
  },
}
