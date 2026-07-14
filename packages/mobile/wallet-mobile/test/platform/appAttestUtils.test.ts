import { describe, expect, it } from "vitest"
import {
  CLIENT_DATA_CONTENT_LEN,
  CLIENT_DATA_GRUMPKIN_PK_X_OFFSET,
  CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET,
  CLIENT_DATA_TPK_M_X_OFFSET,
  CLIENT_DATA_TPK_M_Y_OFFSET,
  CLIENT_DATA_VERSION,
  CLIENT_DATA_VERSION_OFFSET,
} from "../../src/platform/appAttest/appAttestConstants"
import { buildClientData, getAsn1ElementLength } from "../../src/platform/appAttest/appAttestUtils"

function bytes(start: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, i) => (start + i) & 0xff)
}

describe("appAttestUtils client_data v2", () => {
  it("builds long-form DER client_data with Grumpkin and tagging keys", () => {
    const grumpkinX = bytes(0x10)
    const grumpkinY = bytes(0x30)
    const tpkMX = bytes(0x50)
    const tpkMY = bytes(0x70)

    const clientData = buildClientData(grumpkinX, grumpkinY, tpkMX, tpkMY)

    expect(Array.from(clientData.slice(0, 3))).toEqual([0x30, 0x81, CLIENT_DATA_CONTENT_LEN])
    expect(getAsn1ElementLength(clientData)).toBe(135)
    expect(Array.from(clientData.slice(CLIENT_DATA_GRUMPKIN_PK_X_OFFSET, 35))).toEqual(
      Array.from(grumpkinX),
    )
    expect(Array.from(clientData.slice(CLIENT_DATA_GRUMPKIN_PK_Y_OFFSET, 67))).toEqual(
      Array.from(grumpkinY),
    )
    expect(Array.from(clientData.slice(CLIENT_DATA_TPK_M_X_OFFSET, 99))).toEqual(Array.from(tpkMX))
    expect(Array.from(clientData.slice(CLIENT_DATA_TPK_M_Y_OFFSET, 131))).toEqual(
      Array.from(tpkMY),
    )
    expect(Array.from(clientData.slice(CLIENT_DATA_VERSION_OFFSET, 135))).toEqual([
      0,
      0,
      0,
      CLIENT_DATA_VERSION,
    ])
  })

  it("rejects coordinates that are not 32 bytes", () => {
    expect(() => buildClientData(new Uint8Array(31), bytes(0x30), bytes(0x50), bytes(0x70)))
      .toThrow(/32 bytes/)
  })

  it("parses short and long-form ASN.1 lengths", () => {
    expect(getAsn1ElementLength(Uint8Array.from([0x30, 0x02, 0xaa, 0xbb]))).toBe(4)
    expect(getAsn1ElementLength(Uint8Array.from([0x30, 0x81, 0x84, ...new Array(132).fill(0)])))
      .toBe(135)
  })
})
