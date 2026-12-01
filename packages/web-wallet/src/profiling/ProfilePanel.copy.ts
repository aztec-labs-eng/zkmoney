export default {
  pill: {
    title: "PROF",
    record: "Rec",
    stop: "Stop",
    download: "JSON",
    downloadTitle: "Download JSON",
  },
  page: {
    title: "PROFILE — {name} — {duration}",
    minDuration: "min {duration}",
    download: "JSON",
    close: "Close",
  },
  chips: {
    spans: "{count} spans",
    provingOn: "proving on",
    provingOff: "proving off",
    cores: "{count} cores",
    zoneOff: "zone tracking OFF — spans unparented",
  },
  waterfall: {
    status:
      "{total} total · {spans} spans · drag to pan · wheel to scroll · ctrl+wheel or shift+drag to zoom",
    statusZoomed:
      "{total} total · {spans} spans · {zoom}x zoom · drag to pan · wheel to scroll · ctrl+wheel or shift+drag to zoom",
    fit: "fit",
    collapseAll: "collapse all",
    expandAll: "expand all",
  },
  tables: {
    byCategory: "BY CATEGORY",
    tee: "TEE (ENCLAVE)",
    circuits: "CIRCUIT EXECUTIONS",
    topWasm: "TOP WASM",
    topRpc: "TOP RPC",
    max: "max {duration}",
  },
} as const
