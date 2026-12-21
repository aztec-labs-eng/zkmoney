import { WalletError } from "@obsidion/core/errors"
import type { QueryFactory } from "@obsidion/front-core"

/**
 * The Wrapped video as a file, downloaded once a view first reads it. The share sheet takes it only
 * within the tap on Share, too soon for a 5 MB download, so the player reads it as it opens.
 */
export const wrappedVideos = (query: QueryFactory) =>
  query<[url: string], File>("wrappedVideo", {
    load: async (url, signal) => {
      try {
        const res = await fetch(url, { signal })
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return new File([await res.blob()], url.split("/").pop() || "wrapped.mp4", {
          type: "video/mp4",
        })
      } catch (cause) {
        throw new WalletError("wrapped.videoUnread", url, { cause })
      }
    },
  })
