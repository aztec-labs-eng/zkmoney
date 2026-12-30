/**
 * What the phone's share sheet takes to send `url` after `message`. Android's drops a `url` of its
 * own, so there the link ends the message.
 */
export const shareContent = (message: string, url: string, os: string) =>
  os === "ios" ? { message, url } : { message: `${message}\n${url}` }
