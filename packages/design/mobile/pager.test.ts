import assert from "node:assert/strict"
import { test } from "node:test"
import {
  fadeShare,
  PAGE_FLICK,
  pageShare,
  pageTarget,
  rubberBand,
  slideHeight,
  withHeight,
} from "./pager.ts"

test("a slow swipe pages once it moves the pages past a third of a page, and stays short of that", () => {
  assert.equal(pageTarget(0, 0.4, 0, 3), 1)
  assert.equal(pageTarget(1, 0.6, 0, 3), 0)
  assert.equal(pageTarget(0, 0.2, 0, 3), 0)
  assert.equal(pageTarget(1, 1.3, 0, 3), 1)
})

test("a flick pages the way the finger went, however short", () => {
  assert.equal(pageTarget(0, 0.05, -PAGE_FLICK, 3), 1)
  assert.equal(pageTarget(2, 1.95, PAGE_FLICK, 3), 1)
  assert.equal(pageTarget(1, 1.4, PAGE_FLICK + 1, 3), 0)
  assert.equal(pageTarget(1, 1.1, -(PAGE_FLICK - 1), 3), 1)
})

test("a swipe moves one page at most, and never past the first or the last", () => {
  assert.equal(pageTarget(0, 1.9, 0, 3), 1)
  assert.equal(pageTarget(0, -0.5, PAGE_FLICK * 4, 3), 0)
  assert.equal(pageTarget(2, 2.6, -PAGE_FLICK * 4, 3), 2)
  assert.equal(pageTarget(0, 0.8, -PAGE_FLICK, 1), 0)
})

test("the pages follow the finger between the first and the last, and resist past them", () => {
  assert.equal(rubberBand(1.3, 3), 1.3)
  assert.equal(rubberBand(0, 3), 0)
  assert.equal(rubberBand(2, 3), 2)
  const before = rubberBand(-0.5, 3)
  assert.ok(before < 0 && before > -0.5)
  const after = rubberBand(2.5, 3)
  assert.ok(after > 2 && after < 2.5)
  assert.ok(rubberBand(-10, 3) > -1)
  assert.ok(rubberBand(-1, 3) < rubberBand(-0.5, 3))
})

test("a page shows in full on its place and fades out over one page either side", () => {
  assert.equal(pageShare(1, 1), 1)
  assert.equal(pageShare(1, 1.25), 0.75)
  assert.equal(pageShare(0, 0.5), 0.5)
  assert.equal(pageShare(2, 0.9), 0)
})

test("Reduce Motion fades the leaving page out as the new one comes, and shows no page in between", () => {
  assert.equal(fadeShare(2, 2, 0, 0.25), 0.25)
  assert.equal(fadeShare(0, 2, 0, 0.25), 0.75)
  assert.equal(fadeShare(1, 2, 0, 0.25), 0)
  assert.equal(fadeShare(1, 1, 1, 0), 1)
})

test("the strip takes the height of the pages it lies between", () => {
  assert.equal(slideHeight([88, 88, 128], 1.5), 108)
  assert.equal(slideHeight([88, 88, 128], 2), 128)
  assert.equal(slideHeight([88, 88, 128], -0.4), 88)
  assert.equal(slideHeight([88, 88, 128], 2.3), 128)
})

test("the slide sizes the strip only once every page has its height, and leaves it to the page that shows until then", () => {
  assert.equal(slideHeight([], 0), undefined)
  assert.equal(slideHeight([0, 0, 0], 0), undefined)
  assert.equal(slideHeight([88, 0, 128], 0.5), undefined)
  assert.equal(slideHeight([88, 96, 0], 0.5), undefined)
  assert.equal(slideHeight([88, 96, 128], 1.5), 112)
})

test("a page's height joins the heights its strip and the other strips on the slide measured", () => {
  assert.deepEqual(withHeight([], 3, 1, 96), [0, 96, 0])
  assert.deepEqual(withHeight([88, 0, 128], 3, 1, 96), [88, 96, 128])
  assert.deepEqual(withHeight([88, 96, 128], 3, 2, 140), [88, 96, 140])
})

test("at rest, the slide gives the strip the height the page that shows gives it by itself", () => {
  const heights = [88, 96, 128]
  heights.forEach((height, page) => assert.equal(slideHeight(heights, page), height))
})
