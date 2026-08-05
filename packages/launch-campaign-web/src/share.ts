import { referralLink, xPostDraft } from "./copy"

// X's web intent cannot attach media, so the share card must ride along as the invite link's OG
// image — invite.zk.money has to serve the card render for the user (backend follow-up, ULT-453).
export function openXCompose(handle: string) {
  const text = `${xPostDraft}\nhttps://${referralLink(handle)}`
  window.open(`https://x.com/intent/post?text=${encodeURIComponent(text)}`, "_blank", "noopener")
}
