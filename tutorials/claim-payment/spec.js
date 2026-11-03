export default {
  title: { text: "Someone sent you money", sub: "Claim a payment sent to your zk.money account", dur: 3.0 },
  outro: { text: "Payments land where you already look", sub: "Try it: open a paylink → Accept → done", dur: 3.2 },
  poster: "claim-prompt",
  defaultZoom: 1,
  beats: {
    "claim-prompt": { caption: "A payment link opens the claim prompt — amount, note, one tap", capPos: "bottom", hold: 1.2 },
    claiming: { caption: "Confirm with passkey — claimed privately", capPos: "bottom", badge: "Sped up", speed: 3, cursor: false },
    handoff: { caption: "The claim hands off to your notifications", capPos: "bottom", hold: 0.6 },
    notification: { caption: "Received — it's in your balance already", capPos: "bottom" },
    "tx-detail": { caption: "Every claim leaves a receipt you can open", capPos: "bottom", hold: 1.0 },
  },
}
