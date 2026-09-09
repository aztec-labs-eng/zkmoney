import { describe, expect, it } from "vitest"
import { parseMessage } from "../src/message"
import { binaryToBytes } from "../src/bytes"
import { wasRebuilt } from "../src/rebuilt"

const parse = (raw: string) => parseMessage(binaryToBytes(raw)).headers

describe("recognising a gateway that re-serialised the message", () => {
  // Trustifi delivers Google's own Authentication-Results as encoded words. Google writes it as
  // plain ASCII, so something decoded the whole block and wrote it out again.
  it("sees a receiver header carrying encoded words", () => {
    const raw =
      "Authentication-Results:\r\n =?UTF-8?Q?mx=2Egoogle=2Ecom=3B_dkim=3Dpass?=\r\n" +
      "From: a@b.com\r\n\r\nbody\r\n"
    expect(wasRebuilt(parse(raw))).toBe(true)
  })

  it("leaves an ordinary relayed message alone", () => {
    const raw =
      "Authentication-Results: mx.google.com; dkim=pass header.i=@b.com\r\n" +
      "Received: from x.example by mx.google.com; Tue, 01 Sep 2026 13:08:02 +0000\r\n" +
      "Subject: =?UTF-8?Q?an_encoded_subject?=\r\n" +
      "From: a@b.com\r\n\r\nbody\r\n"
    expect(wasRebuilt(parse(raw))).toBe(false)
  })

  // A nodemailer boundary identifies a library, not an edit: a sender using nodemailer produces
  // the same thing.
  it("does not read a MIME boundary as a rewrite", () => {
    const raw =
      'Content-Type: multipart/mixed; boundary="--_NmP-6ff6c3747b36cf32-Part_1"\r\n' +
      "From: a@b.com\r\n\r\nbody\r\n"
    expect(wasRebuilt(parse(raw))).toBe(false)
  })
})
