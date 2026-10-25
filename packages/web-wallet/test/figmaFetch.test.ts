import { fileName, frameSpec, hex, icons, imageRefs, type FigmaNode } from "../scripts/figma/fetch"

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

const frame: FigmaNode = {
  id: "1:1",
  name: "Mobile · S3 · Error",
  type: "FRAME",
  absoluteBoundingBox: box(100, 200, 402, 874),
  fills: [{ type: "SOLID", color: { r: 0, g: 0, b: 0, a: 1 } }],
  layoutMode: "VERTICAL",
  itemSpacing: 12,
  paddingTop: 16,
  children: [
    {
      id: "1:2",
      name: "title",
      type: "TEXT",
      absoluteBoundingBox: box(120, 240, 362, 42),
      characters: "Something went wrong",
      style: {
        fontFamily: "Sen",
        fontWeight: 700,
        fontSize: 38,
        lineHeightPx: 41.8,
        textAlignHorizontal: "CENTER",
      },
    },
    {
      id: "1:3",
      name: "micro/exclamation-triangle",
      type: "INSTANCE",
      absoluteBoundingBox: box(187, 370, 28, 28),
      children: [{ id: "1:4", name: "Vector", type: "VECTOR" }],
    },
    {
      id: "1:5",
      name: "hidden",
      type: "FRAME",
      visible: false,
      fills: [{ type: "IMAGE", imageRef: "hidden-node" }],
    },
    {
      id: "1:6",
      name: "badge",
      type: "RECTANGLE",
      fills: [
        { type: "IMAGE", imageRef: "abc", scaleMode: "FILL" },
        { type: "IMAGE", imageRef: "hidden-paint", visible: false },
      ],
    },
  ],
}

describe("figma fetch", () => {
  it("writes one line per visible node, relative to the frame", () => {
    expect(frameSpec(frame).split("\n")).toEqual([
      'FRAME 1:1 "Mobile · S3 · Error" @0,0 402x874 vertical gap=12 pad=16,0,0,0 align=MIN/MIN fill=#000000',
      '  TEXT 1:2 "title" @20,40 362x42 font=Sen 700 38/41.8 ls=0 center "Something went wrong"',
      '  INSTANCE 1:3 "micro/exclamation-triangle" @87,170 28x28 svg=icons/micro-exclamation-triangle-1-3.svg',
      '  RECTANGLE 1:6 "badge" fill=image(abc FILL)',
      "",
    ])
  })

  it("finds icons and bitmap fills", () => {
    expect([...icons(frame)]).toEqual([["micro-exclamation-triangle-1-3", "1:3"]])
    expect([...imageRefs(frame)]).toEqual(["abc"])
  })

  it("formats colors and names", () => {
    expect(hex({ r: 1, g: 0.5, b: 0, a: 1 }, 0.5)).toBe("#ff8000/0.5")
    expect(fileName("Mobile · S3 · Error")).toBe("mobile-s3-error")
  })
})
