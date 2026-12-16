import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js"
import { FontLoader } from "three/addons/loaders/FontLoader.js"
import { TextGeometry } from "three/addons/geometries/TextGeometry.js"
import { MeshSurfaceSampler } from "three/addons/math/MeshSurfaceSampler.js"

// The hero's portal: metal dollar signs drift into a line of light and leave it as particles and
// hex glyphs. Loaded on demand by hero.ts, so the page never waits on three.js.

const LINE_X = 0
const LINE_H = 2.7
const LINE_W = 5
const LINE_PH = 4.2
const SPEED = 1.55
const SPACING = 4.4
const COUNT = 4
const LOOP = SPACING * COUNT
const END_X = 2.4
const GLYPHS = "0123456789abcdef••••"
const GLYPH_P = 0.035
const BACKGROUND = 0x1e1e1e

const PASS_VERTEX = `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`

/** Renders the portal into `canvas`, sized to `stage`, until the returned stop function runs. */
export async function startPortal(
  stage: HTMLElement,
  canvas: HTMLCanvasElement,
): Promise<() => void> {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: "high-performance",
  })
  const small = stage.clientWidth < 900
  // Phones get fewer particles: the simulation runs on the main thread every frame.
  const SAMPLES = small ? 5000 : 12000
  const MAX = small ? 24000 : 60000
  const GMAX = small ? 2000 : 4000
  const DUST = small ? 140 : 340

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
  const lineLight = new THREE.PointLight(0xf2f2f5, 0, 5, 1.8)
  lineLight.position.set(-0.4, 0, 0.9)
  scene.add(lineLight)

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

  const items = Array.from({ length: COUNT }, (_, i) => {
    const mesh = new THREE.Mesh(dollarGeo, dollarMat)
    const group = new THREE.Group()
    group.add(mesh)
    scene.add(group)
    const sampler = new MeshSurfaceSampler(mesh).build()
    const local = new Float32Array(SAMPLES * 3)
    const p = new THREE.Vector3()
    for (let s = 0; s < SAMPLES; s++) {
      sampler.sample(p)
      local.set([p.x, p.y, p.z], s * 3)
    }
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

  // Sparks and dust: soft round points.
  const pPos = new Float32Array(MAX * 3)
  const pVel = new Float32Array(MAX * 3)
  const pAge = new Float32Array(MAX).fill(1)
  const pLife = new Float32Array(MAX).fill(1)
  const pAlpha = new Float32Array(MAX)
  const pSize = new Float32Array(MAX)
  const pBase = new Float32Array(MAX)
  const pTint = new Float32Array(MAX)
  let head = 0
  const pGeo = new THREE.BufferGeometry()
  pGeo.setAttribute("position", dynamic(pPos, 3))
  pGeo.setAttribute("aAlpha", dynamic(pAlpha, 1))
  pGeo.setAttribute("aSize", dynamic(pSize, 1))
  pGeo.setAttribute("aTint", new THREE.BufferAttribute(pTint, 1))
  const pMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uScale: { value: 1 } },
    vertexShader: `
      attribute float aAlpha; attribute float aSize; attribute float aTint;
      uniform float uScale; varying float vAlpha; varying float vTint;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aSize * uScale / -mv.z;
        vAlpha = aAlpha; vTint = aTint;
      }`,
    fragmentShader: `
      varying float vAlpha; varying float vTint;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = 1.0 - smoothstep(0.0, 0.5, d);
        vec3 silver = vec3(0.86, 0.87, 0.9);
        vec3 indigo = vec3(0.40, 0.43, 0.94);
        vec3 c = mix(silver, indigo, vTint) * (0.4 + 0.45 * a * a);
        gl_FragColor = vec4(c, a * vAlpha);
      }`,
  })
  const points = new THREE.Points(pGeo, pMat)
  points.frustumCulled = false
  scene.add(points)

  function emit(x: number, y: number, z: number, spark = false) {
    const i = head
    head = (head + 1) % MAX
    pPos[i * 3] = x
    pPos[i * 3 + 1] = y
    pPos[i * 3 + 2] = z
    pAge[i] = 0
    if (spark) {
      const a = Math.random() * Math.PI * 2
      const s = 0.5 + Math.random() * 2.4
      pVel[i * 3] = Math.cos(a) * s * 0.7 + 0.2
      pVel[i * 3 + 1] = Math.sin(a) * s
      pVel[i * 3 + 2] = (Math.random() - 0.5) * 0.6
      pLife[i] = 0.3 + Math.random() * 0.7
      pBase[i] = 1.2 + Math.random() * 2.2
      pTint[i] = Math.random() * 0.3
      return
    }
    const r = Math.hypot(y, z) || 1
    const out = 0.3 + Math.random() * 1.3
    pVel[i * 3] = 0.5 + Math.pow(Math.random(), 1.4) * 2.8
    pVel[i * 3 + 1] = (y / r) * out + (Math.random() - 0.5) * 0.5
    pVel[i * 3 + 2] = (z / r) * out + (Math.random() - 0.5) * 0.5
    pLife[i] = 1.4 + Math.random() * 1.2
    pBase[i] = 1.6 + Math.random() * 3.2
    pTint[i] = Math.random() < 0.22 ? 0.6 + Math.random() * 0.4 : Math.random() * 0.25
  }

  const dPos = new Float32Array(DUST * 3)
  const dAlpha = new Float32Array(DUST)
  const dSize = new Float32Array(DUST)
  const dTint = new Float32Array(DUST)
  for (let i = 0; i < DUST; i++) {
    dPos.set(
      [(Math.random() - 0.5) * 24, (Math.random() - 0.5) * 7, -5 + Math.random() * 5.5],
      i * 3,
    )
    dAlpha[i] = 0.06 + Math.random() * 0.2
    dSize[i] = 0.7 + Math.random() * 1.5
    dTint[i] = Math.random() * 0.3
  }
  const dGeo = new THREE.BufferGeometry()
  dGeo.setAttribute("position", dynamic(dPos, 3))
  dGeo.setAttribute("aAlpha", new THREE.BufferAttribute(dAlpha, 1))
  dGeo.setAttribute("aSize", new THREE.BufferAttribute(dSize, 1))
  dGeo.setAttribute("aTint", new THREE.BufferAttribute(dTint, 1))
  const dust = new THREE.Points(dGeo, pMat)
  dust.frustumCulled = false
  scene.add(dust)

  // Hex glyphs: points that sample a 5x4 glyph atlas once they have grown out of a dot.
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
      g.font =
        ch === "•"
          ? '600 64px "Sen", system-ui, sans-serif'
          : '600 44px "Sen", system-ui, sans-serif'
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
  const gMorph = new Float32Array(GMAX)
  const gTint = new Float32Array(GMAX)
  const gGlyph = new Float32Array(GMAX)
  let gHead = 0
  const gGeo = new THREE.BufferGeometry()
  const glyphAttributes: [string, Float32Array, number][] = [
    ["position", gPos, 3],
    ["aAlpha", gAlpha, 1],
    ["aSize", gSize, 1],
    ["aMorph", gMorph, 1],
    ["aTint", gTint, 1],
    ["aGlyph", gGlyph, 1],
  ]
  for (const [name, arr, n] of glyphAttributes) gGeo.setAttribute(name, dynamic(arr, n))
  const gMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uScale: pMat.uniforms.uScale, uAtlas: { value: atlasTex } },
    vertexShader: `
      attribute float aAlpha; attribute float aSize; attribute float aMorph; attribute float aTint; attribute float aGlyph;
      uniform float uScale; varying float vAlpha; varying float vMorph; varying float vTint; varying float vGlyph;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aSize * uScale / -mv.z;
        vAlpha = aAlpha; vMorph = aMorph; vTint = aTint; vGlyph = aGlyph;
      }`,
    fragmentShader: `
      uniform sampler2D uAtlas;
      varying float vAlpha; varying float vMorph; varying float vTint; varying float vGlyph;
      void main() {
        vec2 pc = vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y);
        float col = mod(vGlyph, 5.0);
        float row = floor(vGlyph / 5.0);
        float g = texture2D(uAtlas, (pc + vec2(col, 3.0 - row)) / vec2(5.0, 4.0)).a;
        float d = length(gl_PointCoord - 0.5);
        float dotA = 1.0 - smoothstep(0.0, 0.2, d);
        float a = mix(dotA, g, vMorph);
        vec3 c = mix(vec3(0.88, 0.88, 0.9), vec3(0.5, 0.5, 0.53), vTint);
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
    gVel[i * 3] = 0.6 + Math.random() * 1.6
    gVel[i * 3 + 1] = (y / r) * (0.15 + Math.random() * 0.5) + (Math.random() - 0.5) * 0.3
    gVel[i * 3 + 2] = (Math.random() - 0.5) * 0.8
    gAge[i] = 0
    gLife[i] = 3.6 + Math.random() * 1.6
    gBase[i] = 11 + Math.random() * 6
    gGlyph[i] = Math.floor(Math.random() * GLYPHS.length)
  }

  // The line of light, jittering harder as a dollar passes through.
  const lineMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: THREE.AdditiveBlending,
    toneMapped: false,
    uniforms: { uTime: { value: 0 }, uPulse: { value: 0 } },
    vertexShader: PASS_VERTEX,
    fragmentShader: `
      varying vec2 vUv; uniform float uTime; uniform float uPulse;
      float h(float n){ return fract(sin(n) * 43758.5453); }
      float n1(float x){ float i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f); return mix(h(i), h(i + 1.0), f); }
      void main(){
        float x = (vUv.x - 0.5) * ${LINE_W.toFixed(2)};
        float yy = (vUv.y - 0.5) * ${LINE_PH.toFixed(2)};
        float y = yy / ${(LINE_H / 2).toFixed(3)};
        float j = (n1(y * 9.0 + uTime * 7.0) - 0.5) * (0.016 + 0.05 * uPulse) + (n1(y * 33.0 - uTime * 19.0) - 0.5) * (0.008 + 0.022 * uPulse);
        float d = abs(x - j);
        vec2 e = abs(vUv * 2.0 - 1.0);
        float win = (1.0 - smoothstep(0.7, 1.0, e.x)) * (1.0 - smoothstep(0.7, 1.0, e.y));
        float body = smoothstep(1.12, 0.55, abs(y));
        float tip = smoothstep(1.0, 0.82, abs(y));
        float core = exp(-d * d / (0.00011 + 0.00016 * uPulse)) * tip;
        float glow = exp(-d / (0.03 + 0.035 * uPulse)) * body;
        float haze = exp(-d / (0.22 + 0.14 * uPulse)) * exp(-yy * yy / 1.1);
        float flick = 0.86 + 0.14 * n1(uTime * 23.0 + y * 2.0);
        vec3 c = vec3(1.0) * core * (4.2 + 2.6 * uPulse) + vec3(0.9, 0.9, 0.94) * glow * (0.9 + 1.3 * uPulse) + vec3(0.7, 0.7, 0.76) * haze * (0.1 + 0.24 * uPulse);
        gl_FragColor = vec4(c * flick * win, 1.0);
      }`,
  })
  const line = new THREE.Mesh(new THREE.PlaneGeometry(LINE_W, LINE_PH), lineMat)
  line.position.set(LINE_X, 0.04, 0.05)
  line.renderOrder = 10
  scene.add(line)

  const composer = new EffectComposer(renderer)
  composer.addPass(new RenderPass(scene, camera))
  // Clamps NaN and overbright pixels before the bloom spreads them.
  composer.addPass(
    new ShaderPass({
      uniforms: { tDiffuse: { value: null } },
      vertexShader: PASS_VERTEX,
      fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
        void main(){ vec4 c = texture2D(tDiffuse, vUv); c.rgb = any(isnan(c.rgb)) ? vec3(0.0) : min(c.rgb, vec3(3.0)); gl_FragColor = c; }`,
    }),
  )
  composer.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), 0.36, 0.35, 2.6))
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
    camera.updateProjectionMatrix()
    pMat.uniforms.uScale.value = h * renderer.getPixelRatio() * 0.022
  }
  resize()
  const resizer = new ResizeObserver(resize)
  resizer.observe(stage)

  let time = 0
  let pulse = 0
  let sparks = 0
  const v = new THREE.Vector3()

  function step(dt: number) {
    time += dt
    let near = 0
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
      near = Math.max(near, 1 - Math.min(1, Math.abs(x - LINE_X) / 1.6))
      if (x < LINE_X - 1.4) continue
      const m = it.mesh.matrixWorld
      for (let s = 0; s < SAMPLES; s++) {
        if (it.emitted[s]) continue
        v.set(it.local[s * 3], it.local[s * 3 + 1], it.local[s * 3 + 2]).applyMatrix4(m)
        if (v.x < LINE_X) continue
        it.emitted[s] = 1
        emit(LINE_X + Math.random() * 0.04, v.y, v.z)
        if (Math.random() < GLYPH_P) emitGlyph(LINE_X + 0.02, v.y, v.z)
      }
    }
    pulse += (near - pulse) * Math.min(1, dt * 6)
    sparks += dt * (10 + 120 * pulse)
    for (; sparks >= 1; sparks--)
      emit(LINE_X, (Math.random() - 0.5) * LINE_H * 0.8, (Math.random() - 0.5) * 0.1, true)
    lineMat.uniforms.uTime.value = time
    lineMat.uniforms.uPulse.value = pulse
    lineLight.intensity = 0.1 + 0.8 * pulse

    for (let i = 0; i < DUST; i++) {
      dPos[i * 3] += 0.09 * dt
      if (dPos[i * 3] > 12) dPos[i * 3] -= 24
    }
    dGeo.attributes.position.needsUpdate = true

    const damp = Math.exp(-1.3 * dt)
    const drag = Math.exp(-0.12 * dt)
    for (let i = 0; i < MAX; i++) {
      if (pAge[i] >= pLife[i]) {
        pAlpha[i] = 0
        continue
      }
      pAge[i] += dt
      const k = i * 3
      const y = pPos[k + 1]
      const z = pPos[k + 2]
      pVel[k] += 1.0 * dt
      pVel[k + 1] += (-z * 0.5 + 0.35 * Math.sin(pPos[k] * 1.3 + time * 1.7 + i)) * dt
      pVel[k + 2] += y * 0.5 * dt
      pVel[k] *= drag
      pVel[k + 1] *= damp
      pVel[k + 2] *= damp
      pPos[k] += pVel[k] * dt
      pPos[k + 1] += pVel[k + 1] * dt
      pPos[k + 2] += pVel[k + 2] * dt
      const t = Math.min(1, pAge[i] / pLife[i])
      pAlpha[i] = 0.85 * Math.min(1, pAge[i] * 14) * Math.pow(1 - t, 0.9)
      pSize[i] = pBase[i] * (1.25 - 0.85 * t)
    }
    pGeo.attributes.position.needsUpdate = true
    pGeo.attributes.aAlpha.needsUpdate = true
    pGeo.attributes.aSize.needsUpdate = true

    for (let i = 0; i < GMAX; i++) {
      if (gAge[i] >= gLife[i]) {
        gAlpha[i] = 0
        continue
      }
      gAge[i] += dt
      const k = i * 3
      gVel[k] += 0.55 * dt
      gVel[k] *= drag
      gVel[k + 1] += 0.25 * Math.sin(gPos[k] * 0.9 + time * 1.3 + i) * dt
      gVel[k + 1] *= damp
      gVel[k + 2] *= damp
      gPos[k] += gVel[k] * dt
      gPos[k + 1] += gVel[k + 1] * dt
      gPos[k + 2] += gVel[k + 2] * dt
      const t = gAge[i] / gLife[i]
      const mo = Math.min(1, Math.max(0, (gAge[i] - 0.12) / 0.5))
      gMorph[i] = mo * mo * (3 - 2 * mo)
      gSize[i] = 3 + (gBase[i] - 3) * gMorph[i]
      gAlpha[i] = 0.9 * Math.min(1, gAge[i] * 10) * Math.pow(1 - t, 1.2)
      gTint[i] = 0.9 * Math.min(1, gAge[i] / 2.2)
      if (gMorph[i] > 0.5 && Math.random() < dt * 3)
        gGlyph[i] = Math.floor(Math.random() * GLYPHS.length)
    }
    for (const a of Object.values(gGeo.attributes)) a.needsUpdate = true
  }

  // Starts mid-flight, so the first frame already shows a dollar crossing the line.
  for (let i = 0; i < 120; i++) step(1 / 60)

  let visible = true
  const watcher = new IntersectionObserver(([e]) => (visible = e.isIntersecting))
  watcher.observe(stage)
  let last = performance.now()
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.05, (now - last) / 1000)
    last = now
    if (!visible || document.hidden) return
    step(dt)
    composer.render()
  })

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
