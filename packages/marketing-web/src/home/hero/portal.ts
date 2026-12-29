import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { FontLoader } from "three/addons/loaders/FontLoader.js"
import { TextGeometry } from "three/addons/geometries/TextGeometry.js"
import { MeshSurfaceSampler } from "three/addons/math/MeshSurfaceSampler.js"

// The hero's portal: extruded Sen dollar signs drift through a quiet seam and leave as numerals.
// Loaded on demand by hero.ts, so the page never waits on three.js. The hero's still is a capture
// of the first frame (public/home/portal-start*.webp). Recapture it when the look or framing
// changes.

const LINE_X = 0
const LINE_H = 2.7
const LINE_W = 5
const LINE_PH = 4.2
const SPEED = 1.55
const SPACING = 4.4
const COUNT = 4
const LOOP = SPACING * COUNT
const END_X = 2.4
const GLYPHS = "0123456789"
const BACKGROUND = 0x1e1e1e
// The shortest gap between rendered frames. Screens of 120 Hz and faster get every other frame,
// about 60 a second. Screens up to 90 Hz keep every frame.
const MIN_FRAME_GAP_MS = 10

const PASS_VERTEX = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`

/** Renders the portal into `canvas`, sized to `stage`, until the returned stop function runs. */
export async function startPortal(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
): Promise<() => void> {
  // No antialias: the composer renders into its own targets, so the canvas's MSAA buffer would
  // only cost memory. The default power preference keeps dual-GPU laptops on the integrated GPU.
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false })
  const small = stage.clientWidth < 900
  // Phones sample the dollar signs a little more coarsely.
  const SAMPLES = small ? 5000 : 12000
  const GMAX = small ? 2000 : 4000

  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2))
  renderer.setClearColor(BACKGROUND, 1)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.6
  renderer.localClippingEnabled = true

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(BACKGROUND)
  scene.environment = studioLight(renderer)

  const camera = new THREE.PerspectiveCamera(28, 2, 0.1, 100)
  camera.position.set(0, 0.55, 12.5)
  camera.lookAt(0, 0, 0)

  const clip = new THREE.Plane(new THREE.Vector3(-1, 0, 0), LINE_X)
  // A true extruded dollar in the site's Sen typeface: the shape, not a picture stretched over
  // geometry. Every face catches the same studio light as the closing and mobile renders.
  const font = await new FontLoader().loadAsync("/home/sen-dollar.typeface.json")
  const dollarGeo = new TextGeometry("$", {
    font,
    size: 1.75,
    depth: 0.36,
    curveSegments: 24,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.055,
    bevelSegments: 8,
  })
  dollarGeo.center()
  dollarGeo.computeVertexNormals()
  const dollarMat = new THREE.MeshPhysicalMaterial({
    color: 0xd2d4de,
    metalness: 1,
    roughness: 0.3,
    clearcoat: 0.35,
    clearcoatRoughness: 0.3,
    clippingPlanes: [clip],
  })

  // The dollars share one geometry, so one surface sample serves all of them.
  const sampler = new MeshSurfaceSampler(new THREE.Mesh(dollarGeo)).build()
  const local = new Float32Array(SAMPLES * 3)
  const p = new THREE.Vector3()
  for (let s = 0; s < SAMPLES; s++) {
    sampler.sample(p)
    local.set([p.x, p.y, p.z], s * 3)
  }

  const items = Array.from({ length: COUNT }, (_, i) => {
    const mesh = new THREE.Mesh(dollarGeo, dollarMat)
    const group = new THREE.Group()
    group.add(mesh)
    scene.add(group)
    return {
      group,
      mesh,
      local,
      emitted: new Uint8Array(SAMPLES),
      offset: i * SPACING,
      phase: i * 1.7,
      lastX: -Infinity,
    }
  })

  // Plain numerals sampled from a 5x4 glyph atlas. Their shape and digit stay fixed for life, and
  // their spread and fade keep the field from gathering into a solid block.
  const atlas = document.createElement("canvas")
  atlas.width = 320
  atlas.height = 256
  const atlasTex = new THREE.CanvasTexture(atlas)
  const drawAtlas = () => {
    const g = atlas.getContext("2d")
    if (!g) return
    g.clearRect(0, 0, 320, 256)
    g.fillStyle = "#fff"
    g.textAlign = "center"
    g.textBaseline = "middle"
    Array.from(GLYPHS).forEach((ch, i) => {
      g.font = '600 44px "Sen", system-ui, sans-serif'
      g.fillText(ch, (i % 5) * 64 + 32, Math.floor(i / 5) * 64 + 34)
    })
    atlasTex.needsUpdate = true
  }
  drawAtlas()
  document.fonts?.load('600 44px "Sen"').then(drawAtlas, () => {})

  const gPos = new Float32Array(GMAX * 3)
  const gVel = new Float32Array(GMAX * 3)
  const gAge = new Float32Array(GMAX).fill(1)
  const gLife = new Float32Array(GMAX).fill(1)
  const gBase = new Float32Array(GMAX)
  const gAlpha = new Float32Array(GMAX)
  const gSize = new Float32Array(GMAX)
  const gGlyph = new Float32Array(GMAX)
  let gHead = 0
  const gGeo = new THREE.BufferGeometry()
  const glyphAttributes: [string, Float32Array, number][] = [
    ["position", gPos, 3],
    ["aAlpha", gAlpha, 1],
    ["aSize", gSize, 1],
    ["aGlyph", gGlyph, 1],
  ]
  for (const [name, arr, n] of glyphAttributes) gGeo.setAttribute(name, dynamic(arr, n))
  const gMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { uScale: { value: 1 }, uAtlas: { value: atlasTex } },
    vertexShader: `
      attribute float aAlpha; attribute float aSize; attribute float aGlyph;
      uniform float uScale; varying float vAlpha; varying float vGlyph;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aSize * uScale / -mv.z;
        vAlpha = aAlpha; vGlyph = aGlyph;
      }`,
    fragmentShader: `
      uniform sampler2D uAtlas;
      varying float vAlpha; varying float vGlyph;
      void main() {
        vec2 pc = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y);
        float col = mod(vGlyph, 5.0);
        float row = floor(vGlyph / 5.0);
        float a = texture2D(uAtlas, (pc + vec2(col, 3.0 - row)) / vec2(5.0, 4.0)).a;
        vec3 c = mix(vec3(0.5, 0.5, 0.53), vec3(0.88, 0.88, 0.9), vAlpha);
        gl_FragColor = vec4(c, a * vAlpha);
      }`,
  })
  const glyphs = new THREE.Points(gGeo, gMat)
  glyphs.frustumCulled = false
  scene.add(glyphs)

  function emitGlyph(x: number, y: number, z: number) {
    const i = gHead
    gHead = (gHead + 1) % GMAX
    gPos[i * 3] = x
    gPos[i * 3 + 1] = y
    gPos[i * 3 + 2] = z
    const r = Math.hypot(y, z) || 1
    gVel[i * 3] = 0.45 + Math.random() * 1.05
    gVel[i * 3 + 1] = (y / r) * (0.18 + Math.random() * 0.55) + (Math.random() - 0.5) * 0.42
    gVel[i * 3 + 2] = (Math.random() - 0.5) * 0.85
    gAge[i] = 0
    gLife[i] = 5 + Math.random() * 3.5
    gBase[i] = 12 + Math.random() * 7
    gGlyph[i] = Math.floor(Math.random() * GLYPHS.length)
  }

  // The line of light. It stays steady as the dollars pass through.
  const lineMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: { uTime: { value: 0 } },
    vertexShader: PASS_VERTEX,
    fragmentShader: `
      varying vec2 vUv; uniform float uTime;
      float h(float n){ return fract(sin(n) * 43758.5453); }
      float n1(float x){ float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h(i), h(i + 1.0), f); }
      void main(){
        float x = (vUv.x - 0.5) * ${LINE_W.toFixed(2)};
        float yy = (vUv.y - 0.5) * ${LINE_PH.toFixed(2)};
        float y = yy / ${(LINE_H / 2).toFixed(3)};
        float j = (n1(y * 9.0 + uTime * 7.0) - 0.5) * 0.016 + (n1(y * 33.0 - uTime * 19.0) - 0.5) * 0.008;
        float d = abs(x - j);
        vec2 e = abs(vUv * 2.0 - 1.0);
        float win = (1.0 - smoothstep(0.7, 1.0, e.x)) * (1.0 - smoothstep(0.7, 1.0, e.y));
        float body = smoothstep(1.12, 0.55, abs(y));
        float tip = smoothstep(1.0, 0.82, abs(y));
        float core = exp(-d * d / 0.00011) * tip;
        float glow = exp(-d / 0.03) * body;
        float haze = exp(-d / 0.22) * exp(-yy * yy / 1.1);
        float flick = 0.94 + 0.06 * n1(uTime * 23.0 + y * 2.0);
        vec3 c = vec3(1.0) * core * 4.2 + vec3(0.9, 0.9, 0.94) * glow * 0.9 + vec3(0.7, 0.7, 0.76) * haze * 0.1;
        gl_FragColor = vec4(c * flick * win, 1.0);
      }`,
  })
  const line = new THREE.Mesh(new THREE.PlaneGeometry(LINE_W, LINE_PH), lineMat)
  line.position.set(LINE_X, 0.04, 0.05)
  line.renderOrder = 10
  scene.add(line)

  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  // Clamps NaN and overbright pixels before the tone map.
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: PASS_VERTEX,
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tDiffuse, vUv); c.rgb = any(isnan(c.rgb)) ? vec3(0.0) : min(c.rgb, vec3(3.0)); gl_FragColor = c; }`,
    }),
  )
  composer.addPass(new OutputPass())
  // Holds the floor at the page's #1e1e1e, so the canvas edge never shows.
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: PASS_VERTEX,
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tDiffuse, vUv); gl_FragColor = vec4(max(c.rgb, vec3(30.0) / 255.0), 1.0); }`,
    }),
  )

  function resize() {
    const w = stage.clientWidth
    const h = stage.clientHeight
    if (!w || !h) return
    renderer.setSize(w, h, false)
    composer.setSize(w, h)
    camera.aspect = w / h
    // Phones frame the portal closer and let the coins run off the sides.
    camera.position.z = 12.5 * Math.max(1, (w < 900 ? 1.7 : 2.7) / camera.aspect)
    // Re-aim, so pulling back shrinks the frame about its center as the still does.
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
    gMat.uniforms.uScale.value = h * renderer.getPixelRatio() * 0.022
  }
  resize()
  const resizer = new ResizeObserver(resize)
  resizer.observe(stage)

  let time = 0
  const v = new THREE.Vector3()

  function step(dt: number) {
    time += dt
    for (const it of items) {
      const x = ((((it.offset + SPEED * time) % LOOP) + LOOP) % LOOP) - LOOP + END_X
      if (x < it.lastX) it.emitted.fill(0)
      it.lastX = x
      const g = it.group
      g.position.set(x, 0.12 * Math.sin(time * 1.1 + it.phase), 0)
      g.rotation.set(
        0.18 * Math.sin(time * 0.7 + it.phase),
        it.phase + time * 0.85,
        0.12 * Math.sin(time * 0.9 + it.phase),
      )
      g.updateMatrixWorld(true)
      if (x < LINE_X - 1.4) continue
      const m = it.mesh.matrixWorld
      for (let s = 0; s < SAMPLES; s++) {
        if (it.emitted[s]) continue
        v.set(it.local[s * 3], it.local[s * 3 + 1], it.local[s * 3 + 2]).applyMatrix4(m)
        if (v.x < LINE_X) continue
        it.emitted[s] = 1
        if (Math.random() < 0.018)
          emitGlyph(LINE_X + 0.08 + Math.random() * 0.55, v.y, v.z + (Math.random() - 0.5) * 1.1)
      }
    }
    lineMat.uniforms.uTime.value = time

    const damp = Math.exp(-1.3 * dt)
    const drag = Math.exp(-0.12 * dt)
    for (let i = 0; i < GMAX; i++) {
      // Age before the death check: a glyph past its life would make the fade below NaN, which
      // some GPUs draw as a white square.
      gAge[i] += dt
      if (gAge[i] >= gLife[i]) {
        gAlpha[i] = 0
        continue
      }
      const k = i * 3
      gVel[k] += 0.18 * dt
      gVel[k] *= drag
      gVel[k + 1] += 0.2 * Math.sin(gPos[k] * 0.7 + time * 0.8 + i) * dt
      gVel[k + 1] *= damp
      gVel[k + 2] *= damp
      gPos[k] += gVel[k] * dt
      gPos[k + 1] += gVel[k + 1] * dt
      gPos[k + 2] += gVel[k + 2] * dt
      const t = gAge[i] / gLife[i]
      gSize[i] = gBase[i]
      // Thin the field before the age fade, so no dense block reaches the right edge.
      const spread = Math.max(0, 1 - gPos[k] / 8)
      gAlpha[i] = 0.78 * Math.min(1, gAge[i] * 5) * Math.pow(1 - t, 1.8) * spread * spread
    }
    for (const a of Object.values(gGeo.attributes)) a.needsUpdate = true
  }

  // Starts mid-flight, so the first frame already shows a dollar crossing the line.
  for (let i = 0; i < 120; i++) step(1 / 60)

  // The loop runs only while the stage is on screen. Hidden tabs get no frames at all.
  let last = performance.now()
  const frame = (now: number) => {
    if (now - last < MIN_FRAME_GAP_MS) return
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    step(dt)
    composer.render()
  }
  const watcher = new IntersectionObserver(([e]) => {
    last = performance.now()
    renderer.setAnimationLoop(e.isIntersecting ? frame : null)
  })
  watcher.observe(stage)

  return () => {
    renderer.setAnimationLoop(null)
    watcher.disconnect()
    resizer.disconnect()
    renderer.dispose()
  }
}

function dynamic(array: Float32Array, size: number) {
  return new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage)
}

/** A soft studio, baked into an environment map, that the metal dollars reflect. */
function studioLight(renderer: THREE.WebGLRenderer) {
  const studio = new THREE.Scene()
  studio.background = new THREE.Color(0.16, 0.165, 0.18)
  const softbox = (w: number, h: number, k: number, x: number, y: number, z: number) => {
    const box = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(k, k, k * 1.03),
        side: THREE.DoubleSide,
      }),
    )
    box.position.set(x, y, z)
    box.lookAt(0, 0, 0)
    studio.add(box)
  }
  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(40, 40),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(0.03, 0.03, 0.035),
      side: THREE.DoubleSide,
    }),
  )
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -4
  studio.add(floor)
  const front = new THREE.PlaneGeometry(12, 7, 1, 8)
  const shade: number[] = []
  for (let i = 0; i < front.attributes.position.count; i++) {
    const t = (front.attributes.position.getY(i) + 3.5) / 7
    const k = 0.25 + 1.35 * t * t
    shade.push(k, k, k * 1.03)
  }
  front.setAttribute("color", new THREE.Float32BufferAttribute(shade, 3))
  const frontBox = new THREE.Mesh(
    front,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }),
  )
  frontBox.position.set(0, 2.5, 7.5)
  frontBox.lookAt(0, 0, 0)
  studio.add(frontBox)
  softbox(9, 2.4, 1.6, 0, 6.5, 1)
  softbox(2.2, 9, 1.4, -7, 0.5, 2.5)
  softbox(2.2, 9, 1.0, 7, 1, 1)
  softbox(6, 6, 0.6, 0, 1, -7)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const texture = pmrem.fromScene(studio, 0.035).texture
  pmrem.dispose()
  return texture
}
