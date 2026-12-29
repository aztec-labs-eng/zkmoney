/**
 * The screens that stand in for the whole app while something blocks it, as the Paper page
 * "Errors (app)" draws them (B1.1 to B1.5). They say what happened and put the next step on the
 * button. None says whether money moved: nothing that blocks the app moves money.
 */
export const copy = {
  notStarted: {
    title: "Your wallet didn't start",
    body: "zk.money keeps trying. Check your connection if this goes on.",
  },
  noPage: {
    title: "Your wallet didn't start",
    body: "Try again, or close zk.money and open it again.",
  },
  offline: {
    title: "Can't reach the network",
    body: "zk.money keeps trying. Check your connection.",
  },
  webView: {
    title: "Update Android System WebView",
    body: "zk.money needs a newer version to run your wallet. Update it, then open zk.money again.",
    cta: "Open Google Play",
  },
  // A build without its wallet page, or with one of another protocol, which only a new build fixes.
  build: {
    title: "Your wallet didn't start",
    body: "This version of zk.money can't run your wallet. Update the app to continue.",
    cta: "Update",
  },
  crashed: {
    title: "This screen stopped working",
    body: "zk.money hit a problem it couldn't fix. Try again to reload it.",
  },
  update: {
    title: "Update zk.money",
    body: "This version of zk.money is out of date. Update the app to continue.",
    cta: "Update",
  },
  tryAgain: "Try again",
  demo: "Try the demo",
}
