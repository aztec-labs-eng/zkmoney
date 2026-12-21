import { WalletError } from "@obsidion/core/errors"
import type { QueryFactory } from "@obsidion/front-core"

/**
 * The Wrapped video as a file, downloaded once a view first reads it. The share sheet takes it only
 * within the tap on Share, too soon for a 5 MB download, so the player reads it as it opens.
 */
export const wrappedVideos = (query: QueryFactory) =>
  query<[url: string], File>("wrappedVideo", {
    load: async (url, signal) => {
      const unread = (cause: unknown) => {
        throw new WalletError("wrapped.videoUnread", url, { cause })
      }
      const res = await fetch(url, { signal }).catch(unread)
      if (!res.ok) throw new WalletError("wrapped.videoUnread", `${url}: HTTP ${res.status}`)
      const blob = await res.blob().catch(unread)
      return new File([blob], url.split("/").pop() || "wrapped.mp4", { type: "video/mp4" })
    },
  })
