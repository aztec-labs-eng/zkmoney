import * as THREE from "three"
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js"
import { OutputPass } from "three/addons/postprocessing/OutputPass.js"
import { RenderPass } from "three/addons/postprocessing/RenderPass.js"
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js"
import { FontLoader } from "three/addons/loaders/FontLoader.js"
import { TextGeometry } from "three/addons/geometries/TextGeometry.js"
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js"

// The hero's portal: extruded Sen dollar signs drift toward a quiet seam of light, a steel box with a
// smoked glass door closes around each one, and its corners and dial lock on at the seam. The
// dollars leave whole, held in their boxes. Loaded on demand by hero.ts, so the page never waits on
// three.js. The hero's still is a capture of the first frame (public/home/portal-start*.webp).
// Recapture it when the look or framing changes.

const { clamp, euclideanModulo, smoothstep } = THREE.MathUtils

const LINE_X = 0
const LINE_H = 2.7
const LINE_W = 5
const LINE_PH = 4.2
const SPEED = 1.55
const SPACING = 4.4
// Enough dollars to fill a stage about 2600px wide, so none appears or leaves in view.
const COUNT = 11
const LOOP = SPACING * COUNT
const SPIN = 0.85
// The dollar's spin per unit of travel.
const SPIN_RATE = SPIN / SPEED
// The box's outer side, and the width and depth of the steel rim around each pane.
const BOX = 1.95
const RIM = 0.12
const RIM_DEPTH = 0.1
// Each box turns its glass front toward the camera, a little to one side so it reads as a box.
const BOX_YAW = 0.36
// How far left of the seam the box starts to close, and where it is shut.
const CLOSE_FROM = 2.9
const SHUT_AT = 0.3
// The distance over which the dollar's spin slows to a stop.
const SETTLE = CLOSE_FROM - SHUT_AT
// The sides close back first and front last, each from this far out.
const SIDES: [number, number, number][] = [
  [0, 0, -1],
  [0, -1, 0],
  [1, 0, 0],
  [0, 1, 0],
  [-1, 0, 0],
  [0, 0, 1],
]
const STAGGER = 0.1
// The share of the close each side takes.
const SIDE_SPAN = 1 - (SIDES.length - 1) * STAGGER
const SIDE_OUT = 0.9
const SIDE_TILT = 0.45
// Steel corners and a dial on the door lock onto the box as it crosses the seam, overshooting a
// little like a click.
const CORNER = 0.3
const LOCK_LENGTH = 0.7
const OVERSHOOT = 1.7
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
  // The stage shows many dollars at once, so they are built from coarse curves, and coarser on
  // phones. At the hero's size the facets don't show.
  const CURVE = small ? 12 : 16
  const BEVEL = small ? 4 : 5

  renderer.setPixelRatio(Math.min(devicePixelRatio, small ? 1.5 : 2))
  renderer.setClearColor(BACKGROUND, 1)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.6

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(BACKGROUND)
  scene.environment = studioLight(renderer)

  const camera = new THREE.PerspectiveCamera(28, 2, 0.1, 100)
  camera.position.set(0, 0.55, 12.5)
  camera.lookAt(0, 0, 0)

  // A true extruded dollar in the site's Sen typeface: the shape, not a picture stretched over
  // geometry. Every face catches the same studio light as the closing and mobile renders.
  const font = await new FontLoader().loadAsync("/home/sen-dollar.typeface.json")
  const dollarGeo = new TextGeometry("$", {
    font,
    size: 1.75,
    depth: 0.36,
    curveSegments: CURVE,
    bevelEnabled: true,
    bevelThickness: 0.09,
    bevelSize: 0.055,
    bevelSegments: BEVEL,
  })
  dollarGeo.center()
  dollarGeo.computeVertexNormals()
  const dollarMat = new THREE.MeshPhysicalMaterial({
    color: 0xd2d4de,
    metalness: 1,
    roughness: 0.3,
    clearcoat: 0.35,
    clearcoatRoughness: 0.3,
  })

  // One side of the box: a beveled steel rim around a steel plate, or around smoked glass on the
  // front. The rims meet without overlapping, so their faces never fight: the front and back rims
  // reach the box's edges, the left and right ones stop at them, and the top and bottom ones stop
  // at all four. Turned into place, a left or right rim's x and a top or bottom rim's y run front
  // to back.
  const outer = BOX / 2 - 0.02
  const inner = outer - RIM
  const short = outer - RIM_DEPTH
  const rim = (x: number, y: number) => {
    const shape = new THREE.Shape()
      .moveTo(-x, -y)
      .lineTo(x, -y)
      .lineTo(x, y)
      .lineTo(-x, y)
      .closePath()
    shape.holes.push(
      new THREE.Path()
        .moveTo(-inner, -inner)
        .lineTo(-inner, inner)
        .lineTo(inner, inner)
        .lineTo(inner, -inner)
        .closePath(),
    )
    return new THREE.ExtrudeGeometry(shape, {
      depth: RIM_DEPTH - 0.04,
      bevelEnabled: true,
      bevelThickness: 0.02,
      bevelSize: 0.02,
      bevelSegments: 3,
    }).center()
  }
  const frontRim = rim(outer, outer)
  const sideRim = rim(short, outer)
  const capRim = rim(short, short)
  const paneGeo = new THREE.PlaneGeometry(inner * 2 + 0.02, inner * 2 + 0.02)
  const plateMat = new THREE.MeshPhysicalMaterial({
    color: 0x3c3f46,
    metalness: 1,
    roughness: 0.46,
    side: THREE.DoubleSide,
  })
  // The way a side's rim and pane face before the side turns into place.
  const facing = new THREE.Vector3(0, 0, 1)
  const lockMat = new THREE.MeshPhysicalMaterial({
    color: 0xc2c5ce,
    metalness: 1,
    roughness: 0.28,
    clearcoat: 0.35,
    clearcoatRoughness: 0.3,
  })
  const corners = new THREE.InstancedMesh(
    new RoundedBoxGeometry(CORNER, CORNER, CORNER, 2, 0.07),
    lockMat,
    COUNT * 8,
  )
  // A two-step combination dial, turned to face out of the door.
  const dials = new THREE.InstancedMesh(
    new THREE.LatheGeometry(
      [
        [0.17, 0],
        [0.165, 0.04],
        [0.15, 0.055],
        [0.085, 0.06],
        [0.08, 0.1],
        [0.065, 0.115],
        [0, 0.115],
      ].map(([r, h]) => new THREE.Vector2(r, h)),
      24,
    ).rotateX(Math.PI / 2),
    lockMat,
    COUNT,
  )
  corners.frustumCulled = false
  dials.frustumCulled = false
  scene.add(corners, dials)
  const cornerAt = BOX / 2 - CORNER / 2 + 0.03
  const cornerSpots = Array.from(
    { length: 8 },
    (_, c) =>
      new THREE.Vector3(
        c & 1 ? cornerAt : -cornerAt,
        c & 2 ? cornerAt : -cornerAt,
        c & 4 ? cornerAt : -cornerAt,
      ),
  )
  const dialSpot = new THREE.Vector3(0.62, 0, BOX / 2)
  const partLocal = new THREE.Matrix4()
  const partWorld = new THREE.Matrix4()
  // A lock part's world matrix: at `spot` on box `g`, at scale `s`.
  const placed = (g: THREE.Object3D, spot: THREE.Vector3, s: number) =>
    partWorld.multiplyMatrices(g.matrixWorld, partLocal.makeScale(s, s, s).setPosition(spot))

  const items = Array.from({ length: COUNT }, (_, i) => {
    const group = new THREE.Group()
    const dollar = new THREE.Mesh(dollarGeo, dollarMat)
    group.add(dollar)
    // Each box gets its own rim and glass materials, so its rims can catch the seam and its glass
    // can darken on its own schedule.
    const rimMat = new THREE.MeshPhysicalMaterial({
      color: 0x666a74,
      metalness: 1,
      roughness: 0.34,
      clearcoat: 0.3,
      clearcoatRoughness: 0.3,
      emissive: 0xffffff,
      emissiveIntensity: 0,
    })
    // Smoked glass with two soft diagonal glints, so the front reads as shut at any size. The glints
    // slide a little as the box turns.
    const paneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uTint: { value: 0 }, uShift: { value: 0 } },
      vertexShader: PASS_VERTEX,
      fragmentShader: `
        varying vec2 vUv; uniform float uTint; uniform float uShift;
        float band(float s, float a, float b, float soft){ return smoothstep(a - soft, a, s) * (1.0 - smoothstep(b, b + soft, s)); }
        void main(){
          float s = (vUv.x + vUv.y) * 0.5 + uShift;
          float glint = 0.06 * band(s, 0.7, 0.78, 0.05) + 0.05 * band(s, 0.84, 0.86, 0.015);
          float a = uTint + glint;
          gl_FragColor = vec4(mix(vec3(0.03, 0.032, 0.04), vec3(0.9, 0.92, 0.96), glint / max(a, 0.001)), a);
        }`,
    })
    const sides = SIDES.map(([nx, ny, nz]) => {
      const pivot = new THREE.Group()
      pivot.quaternion.setFromUnitVectors(facing, new THREE.Vector3(nx, ny, nz))
      const side = new THREE.Group()
      side.add(
        new THREE.Mesh(nz ? frontRim : nx ? sideRim : capRim, rimMat),
        new THREE.Mesh(paneGeo, nz > 0 ? paneMat : plateMat),
      )
      pivot.add(side)
      group.add(pivot)
      return side
    })
    scene.add(group)
    return { group, dollar, sides, rimMat, paneMat, index: i, offset: i * SPACING, phase: i * 1.7 }
  })

  // The line of light. It stays steady as the boxes pass through.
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
    // Phones frame the portal closer and let the boxes run off the sides.
    camera.position.z = 12.5 * Math.max(1, (w < 900 ? 1.7 : 2.7) / camera.aspect)
    // Re-aim, so pulling back shrinks the frame about its center as the still does.
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
  }
  resize()
  const resizer = new ResizeObserver(resize)
  resizer.observe(stage)

  // Starts mid-flight, so the first frame already shows a box closing left of the seam and a
  // sealed one right of it, with the seam in the gap between them.
  let time = (LOOP / 2 + 2.8) / SPEED

  function step(dt: number) {
    time += dt
    // Each dollar's state follows from how far it is left of the seam, so every dollar takes the
    // same path.
    for (const it of items) {
      const x = euclideanModulo(it.offset + SPEED * time, LOOP) - LOOP / 2
      const d = LINE_X - x
      const closing = clamp((CLOSE_FROM - d) / SETTLE, 0, 1)
      const sealed = clamp((SHUT_AT - d) / 1.6, 0, 1)

      const g = it.group
      g.position.set(x, 0.12 * (1 - 0.5 * closing) * Math.sin(time * 1.1 + it.phase), 0)
      const face = Math.atan2(-x, camera.position.z)
      g.rotation.set(0, face + BOX_YAW + 0.1 * sealed * Math.sin(time * 0.6 + it.phase), 0)

      // The spin slows to a stop as the box shuts, with the dollar facing the box's front.
      const r = d - SHUT_AT
      let yaw = 0
      if (r >= SETTLE) yaw = SPIN_RATE * (r - SETTLE / 2)
      else if (r > 0) yaw = (SPIN_RATE * r * r) / (2 * SETTLE)
      const sway = 1 - smoothstep(closing, 0, 1)
      it.dollar.rotation.set(
        0.18 * sway * Math.sin(time * 0.7 + it.phase),
        yaw,
        0.12 * sway * Math.sin(time * 0.9 + it.phase),
      )

      // Each side flies in from outside, turns flat and closes, back first and front last.
      it.sides.forEach((side, k) => {
        const q = clamp((closing - k * STAGGER) / SIDE_SPAN, 0, 1)
        const e = 1 - (1 - q) ** 3
        side.visible = q > 0
        side.scale.setScalar(Math.max(e, 0.001))
        side.position.z = BOX / 2 - RIM_DEPTH / 2 + SIDE_OUT * (1 - e)
        side.rotation.x = SIDE_TILT * (1 - e)
      })

      const lock = clamp((SHUT_AT - d) / LOCK_LENGTH, 0, 1) - 1
      const snap = 1 + (OVERSHOOT + 1) * lock ** 3 + OVERSHOOT * lock ** 2
      g.updateWorldMatrix(false, false)
      cornerSpots.forEach((spot, c) => corners.setMatrixAt(it.index * 8 + c, placed(g, spot, snap)))
      dials.setMatrixAt(it.index, placed(g, dialSpot, snap))

      // The seam catches on the rims as the box passes through it, and the glass darkens.
      const glint = Math.exp(-(d * d) / 0.25)
      it.rimMat.emissiveIntensity = 0.06 * glint
      it.paneMat.uniforms.uTint.value = 0.2 + 0.25 * smoothstep(sealed, 0, 1)
      it.paneMat.uniforms.uShift.value = 0.12 * (g.rotation.y - BOX_YAW)
    }
    corners.instanceMatrix.needsUpdate = true
    dials.instanceMatrix.needsUpdate = true
    lineMat.uniforms.uTime.value = time
  }
  step(0)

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
