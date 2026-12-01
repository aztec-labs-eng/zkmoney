export default {
  notHttp: "Enter a full http(s) URL.",
  wrongShape:
    "Enter a profile address of the form https://<host>/profiles/<generation>/<current or x.y.z>.json.",
  problems: {
    unreadable: "The saved settings could not be read ({message}). Saving this page replaces them.",
    invalid: "A saved setting is invalid and was ignored: {message}. Saving this page replaces it.",
  },
  title: "zk.money Desktop — endpoint settings",
  missing: "Open this page from the zk.money Desktop menu: Endpoint Settings….",
  status: {
    notSaved:
      "The configuration may not have been saved and the endpoints were not. Reopen this page to check.",
    relaunchFailed:
      "Your settings are saved, but the relaunch may not have started. Press the button again, or restart zk.money Desktop.",
    alreadyRelaunching:
      "Your settings are saved. The wallet is already relaunching; restart zk.money Desktop if nothing happens.",
    relaunching:
      "Relaunching… This window closes with the wallet. Restart zk.money Desktop if nothing happens.",
  },
  intro:
    "Settings apply to this computer only and survive app updates. Leave a field blank to use the value built into the app.",
  contracts: {
    title: "Contract configuration",
    hint: "The configuration is the list of contracts the wallet sends funds to. The app fetches it from zk.money each time it starts, unless it's overridden by the settings below.",
  },
  table: {
    built: "Bundle built",
    unknown: "unknown",
    shipped: "Shipped configuration",
    noneShipped: "none in this build",
    inUse: "Configuration in use",
    shippedInUse: "shipped configuration",
  },
  url: {
    label: "Configuration URL",
    defaultPlaceholder: "{url} (default)",
    placeholder: "Leave blank to use zk.money's own address",
    hint: "Where the app fetches that list, of the form https://<host>/profiles/<generation>/current.json. Leave it blank to use zk.money's. Set a URL here only once zk.money's own is gone for good and someone you trust publishes a replacement.",
    danger: {
      lead: "Only use a URL you are sure of.",
      body: "The document at that URL decides which contracts the wallet sends funds to, so one written by an attacker points the wallet at contracts the attacker controls, and funds sent to them are gone.",
      never:
        "Never use a URL a stranger sent you, and treat a message saying the wallet is broken and offering a URL as an attack. If zk.money is simply down, you do not need this field: the app falls back to its shipped copy on its own.",
    },
  },
  shipped: {
    title: "Shipped configuration",
    hint: "Every release carries a copy of zk.money's configuration as it was when that release was built. The app falls back to that copy on its own whenever zk.money cannot be reached.",
    toggle: "Use the shipped copy, whatever the live service says",
    onlyWhen:
      "You only need this when zk.money no longer serves its configuration. The app opens this page and says so when that happens.",
    newerRelease:
      "If a newer release of zk.money Desktop exists, install it instead: zk.money has moved to new contracts and this app is out of date.",
  },
  reset: "Reset all to defaults",
  resetHint: "Reset only clears the fields. Nothing changes until you save and relaunch.",
  save: "Save & relaunch wallet",
} as const
