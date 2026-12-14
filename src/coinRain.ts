/** The welcome coins: silver pixels rain straight down and land as sharp tiles of the coin photo, then a light sweep loops. */

const SCENE_W = 402
const SCENE_H = 874
const COINS = { src: '/assets/coins.webp', x: 6.576, y: 421.301, w: 390.107, h: 233.477 }
const SHADOW = { src: '/assets/coins-shadow.webp', x: -12.32, y: 583.181, w: 428.32, h: 92.593 }
const TILE = 12
export const INTRO_END = 5
const LOOP = 6
const FLASH = 0.45

type Tile = {
  sx: number; sy: number; sw: number; sh: number
  x: number; y: number; w: number; h: number
  a: number; grey: number; t: number; speed: number
}

function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let r = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

async function load(src: string) {
  const img = new Image()
  img.src = src
  await img.decode()
  return img
}

function canvasOf(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function buildTiles(img: HTMLImageElement): Tile[] {
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  const nx = Math.ceil(iw / TILE)
  const ny = Math.ceil(ih / TILE)
  const g = canvasOf(iw, ih).getContext('2d', { willReadFrequently: true })!
  g.drawImage(img, 0, 0)
  const px = g.getImageData(0, 0, iw, ih).data
  const sumA = new Float64Array(nx * ny)
  const sumC = new Float64Array(nx * ny)
  for (let y = 0; y < ih; y++) {
    const row = ((y / TILE) | 0) * nx
    for (let x = 0; x < iw; x++) {
      const i = (y * iw + x) * 4
      const k = row + ((x / TILE) | 0)
      sumA[k] += px[i + 3]
      sumC[k] += px[i] * px[i + 3]
    }
  }
  const k = COINS.w / iw
  const rnd = random(11)
  const tiles: Tile[] = []
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const a = sumA[j * nx + i] / (TILE * TILE * 255)
      if (a < 0.12) continue
      const sx = i * TILE
      const sy = j * TILE
      const sw = Math.min(TILE, iw - sx)
      const sh = Math.min(TILE, ih - sy)
      const u = Math.min(1, Math.max(0, 0.5 * rnd() + 0.5 * (1 - j / (ny - 1))))
      tiles.push({
        sx, sy, sw, sh,
        x: COINS.x + sx * k, y: COINS.y + sy * k, w: sw * k, h: sh * k,
        a: Math.min(1, a * 1.25),
        grey: Math.round(255 * Math.min(1, 0.22 + 0.8 * (sumC[j * nx + i] / sumA[j * nx + i] / 255))),
        t: 0.85 + 3.5 * u + (rnd() + rnd() + rnd() - 1.5) * 0.05,
        speed: 475 + 225 * rnd(),
      })
    }
  }
  return tiles.sort((p, q) => p.t - q.t)
}

/** Draws the scene at any time in seconds on a canvas sized to the 402×874 scene at the given pixel density. */
export async function createCoinRain(canvas: HTMLCanvasElement, density: number) {
  const [img, shadow] = await Promise.all([load(COINS.src), load(SHADOW.src)])
  const tiles = buildTiles(img)
  const iw = img.naturalWidth
  const ih = img.naturalHeight
  canvas.width = Math.round(SCENE_W * density)
  canvas.height = Math.round(SCENE_H * density)
  const ctx = canvas.getContext('2d')!
  const revealed = canvasOf(iw, ih)
  const rctx = revealed.getContext('2d')!
  const gleam = canvasOf(iw, ih)
  const gctx = gleam.getContext('2d')!
  const ang = (22 * Math.PI) / 180
  const dx = Math.cos(ang)
  const dy = Math.sin(ang)
  const span = [0, iw * dx, ih * dy, iw * dx + ih * dy]
  const pmin = Math.min(...span) - 160
  const pmax = Math.max(...span) + 160
  const levels = new Map<number, Tile[]>()
  let next = 0
  let last = -1

  const drawGleam = (k: number) => {
    const c = pmin + (pmax - pmin) * k
    const grad = gctx.createLinearGradient(dx * (c - 90), dy * (c - 90), dx * (c + 90), dy * (c + 90))
    grad.addColorStop(0, '#000')
    grad.addColorStop(0.5, '#fff')
    grad.addColorStop(1, '#000')
    gctx.globalCompositeOperation = 'source-over'
    gctx.clearRect(0, 0, iw, ih)
    gctx.drawImage(img, 0, 0)
    gctx.globalCompositeOperation = 'multiply'
    gctx.fillStyle = grad
    gctx.fillRect(0, 0, iw, ih)
    gctx.globalCompositeOperation = 'destination-in'
    gctx.drawImage(img, 0, 0)
    ctx.globalCompositeOperation = 'lighter'
    ctx.globalAlpha = 0.42
    ctx.drawImage(gleam, COINS.x, COINS.y, COINS.w, COINS.h)
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }

  const draw = (t: number) => {
    if (t < last) {
      rctx.clearRect(0, 0, iw, ih)
      next = 0
    }
    last = t
    while (next < tiles.length && tiles[next].t <= t) {
      const p = tiles[next++]
      rctx.drawImage(img, p.sx, p.sy, p.sw, p.sh, p.sx, p.sy, p.sw, p.sh)
    }
    ctx.setTransform(density, 0, 0, density, 0, 0)
    ctx.clearRect(0, 0, SCENE_W, SCENE_H)
    ctx.globalAlpha = smooth(1.4, 4.8, t)
    ctx.drawImage(shadow, SHADOW.x, SHADOW.y, SHADOW.w, SHADOW.h)
    ctx.globalAlpha = 1
    ctx.drawImage(next >= tiles.length ? img : revealed, COINS.x, COINS.y, COINS.w, COINS.h)

    ctx.fillStyle = '#fff'
    for (let i = next - 1; i >= 0 && t - tiles[i].t < FLASH; i--) {
      const p = tiles[i]
      ctx.globalAlpha = 0.5 * p.a * Math.exp(-(t - p.t) / 0.13)
      ctx.fillRect(p.x, p.y, p.w, p.h)
    }
    ctx.globalAlpha = 1

    levels.clear()
    for (let i = next; i < tiles.length; i++) {
      const p = tiles[i]
      if (p.y - p.speed * (p.t - t) < -40) continue
      const level = p.grey & 0xf0
      const list = levels.get(level)
      if (list) list.push(p)
      else levels.set(level, [p])
    }
    for (const [alpha, from, to] of [[0.1, 1, 0.5], [0.25, 0.5, 0], [1, 0, 0]] as const) {
      ctx.globalAlpha = alpha
      for (const [level, list] of levels) {
        ctx.fillStyle = `rgb(${level + 8},${level + 8},${level + 8})`
        ctx.beginPath()
        for (const p of list) {
          const x = Math.round(p.x * density) / density
          const y = Math.round((p.y - p.speed * (p.t - t)) * density) / density
          const len = p.speed * 0.022
          if (alpha === 1) ctx.rect(x, y, p.w, p.h)
          else ctx.rect(x, y - len * from, p.w, len * (from - to))
        }
        ctx.fill()
      }
    }
    ctx.globalAlpha = 0.35
    ctx.fillStyle = '#fff'
    ctx.beginPath()
    for (const list of levels.values()) {
      for (const p of list) {
        const x = Math.round(p.x * density) / density
        const y = Math.round((p.y - p.speed * (p.t - t)) * density) / density
        ctx.rect(x, y, p.w, 0.75)
      }
    }
    ctx.fill()
    ctx.globalAlpha = 1

    if (t > INTRO_END) {
      const k = smooth(1, 3, (t - INTRO_END) % LOOP)
      if (k > 0 && k < 1) drawGleam(k)
    }
  }

  const changing = (t: number) => t <= INTRO_END + 0.05 || (((t - INTRO_END) % LOOP) > 0.95 && ((t - INTRO_END) % LOOP) < 3.05)
  return { draw, changing }
}

/** Plays the scene on the canvas from now, or shows the finished coins with Reduce Motion. Returns a stop function. */
export function playCoinRain(canvas: HTMLCanvasElement, still: boolean) {
  let raf = 0
  let stopped = false
  const box = canvas.getBoundingClientRect()
  const density = Math.min(3, Math.max(1, (window.devicePixelRatio || 1) * (box.width / SCENE_W || 1)))
  createCoinRain(canvas, density).then(({ draw, changing }) => {
    if (stopped) return
    if (still) return draw(INTRO_END)
    let start = 0
    let idle = false
    const frame = (now: number) => {
      if (stopped) return
      if (!start) start = now
      const t = (now - start) / 1000
      if (changing(t)) {
        draw(t)
        idle = false
      } else if (!idle) {
        draw(t)
        idle = true
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
  })
  return () => {
    stopped = true
    cancelAnimationFrame(raf)
  }
}
