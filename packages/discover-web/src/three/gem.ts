import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  EdgesGeometry,
  Group,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  Points,
  PointsMaterial,
  ShaderMaterial,
  SphereGeometry,
  Vector3,
} from "three"
import type { NotePose } from "../canvas/poses"
import { glowSprite } from "./sprites"

const PURPLE = new Color("#a000ff")
const CYAN = new Color("#0099ff")

/** The sealed note as a true 3D object: a hexagonal bipyramid of luminous glass
 * facets. Facets translate along their normals when the note "opens", the
 * interior points are its private contents, and a back-side fresnel shell gives
 * it a soft rim of light. */
export interface Gem {
  group: Group
  update(pose: PoseIn, t: number, spin: number): void
  dispose(): void
}

export interface PoseIn {
  /** World position (already projected from screen space). */
  x: number
  y: number
  /** World radius. */
  scale: number
  open: number
  alpha: number
  formed: number
  hue: number
  flatten: number
}

const FACE_VERT = /* glsl */ `
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vGrad;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vNormal = normalize(normalMatrix * normal);
    vView = normalize(-mv.xyz);
    vGrad = position.x * 0.5 + 0.5;
    gl_Position = projectionMatrix * mv;
  }
`

const FACE_FRAG = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uAlpha;
  uniform float uHue;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vGrad;
  void main() {
    float fr = pow(1.0 - abs(dot(normalize(vView), normalize(vNormal))), 2.0);
    vec3 col = mix(uA, uB, clamp(vGrad + (uHue - 0.5) * 0.8, 0.0, 1.0));
    float a = uAlpha * (0.085 + fr * 0.6);
    gl_FragColor = vec4(col * a, a);
  }
`

const SHELL_FRAG = /* glsl */ `
  uniform vec3 uA;
  uniform vec3 uB;
  uniform float uAlpha;
  uniform float uHue;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vGrad;
  void main() {
    float fr = pow(1.0 - abs(dot(normalize(vView), normalize(vNormal))), 3.0);
    vec3 col = mix(uA, uB, clamp(vGrad + (uHue - 0.5) * 0.8, 0.0, 1.0));
    float a = uAlpha * fr * 0.26;
    gl_FragColor = vec4(col * a, a);
  }
`

function ring(count: number, radius: number, y: number): Vector3[] {
  const pts: Vector3[] = []
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 - Math.PI / 2
    pts.push(new Vector3(Math.cos(a) * radius, y, Math.sin(a) * radius))
  }
  return pts
}

function faceGeometry(pts: Vector3[]): { geom: BufferGeometry; normal: Vector3 } {
  const tris: Vector3[] = []
  for (let i = 1; i < pts.length - 1; i++) tris.push(pts[0], pts[i], pts[i + 1])
  const positions = new Float32Array(tris.length * 3)
  tris.forEach((v, i) => positions.set([v.x, v.y, v.z], i * 3))
  const geom = new BufferGeometry()
  geom.setAttribute("position", new BufferAttribute(positions, 3))
  const normal = new Vector3()
    .subVectors(pts[1], pts[0])
    .cross(new Vector3().subVectors(pts[2], pts[0]))
    .normalize()
  const normals = new Float32Array(tris.length * 3)
  tris.forEach((_, i) => normals.set([normal.x, normal.y, normal.z], i * 3))
  geom.setAttribute("normal", new BufferAttribute(normals, 3))
  return { geom, normal }
}

function gradientEdges(geom: BufferGeometry, material: LineBasicMaterial): LineSegments {
  const edges = new EdgesGeometry(geom, 12)
  const pos = edges.getAttribute("position")
  const colors = new Float32Array(pos.count * 3)
  const c = new Color()
  for (let i = 0; i < pos.count; i++) {
    c.lerpColors(PURPLE, CYAN, pos.getX(i) * 0.5 + 0.5).multiplyScalar(0.85)
    colors.set([c.r, c.g, c.b], i * 3)
  }
  edges.setAttribute("color", new BufferAttribute(colors, 3))
  return new LineSegments(edges, material)
}

const INTERIOR_3D = [
  [0.42, 0.1, 0.2],
  [-0.3, 0.28, -0.18],
  [0.12, -0.34, 0.3],
  [-0.38, -0.12, 0.22],
  [0.3, 0.34, -0.26],
  [-0.08, 0.05, -0.4],
  [0.05, -0.15, -0.1],
]

export function createGem(): Gem {
  const group = new Group()

  const faceMat = new ShaderMaterial({
    vertexShader: FACE_VERT,
    fragmentShader: FACE_FRAG,
    uniforms: {
      uA: { value: PURPLE.clone() },
      uB: { value: CYAN.clone() },
      uAlpha: { value: 1 },
      uHue: { value: 0.5 },
    },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
  })
  const edgeMat = new LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: AdditiveBlending,
  })

  // Hexagonal bipyramid: 6 cap triangles top and bottom + 6 side quads.
  const topHex = ring(6, 0.82, 0.42)
  const botHex = ring(6, 0.82, -0.42)
  const apexT = new Vector3(0, 1.05, 0)
  const apexB = new Vector3(0, -1.05, 0)
  const faces: { mesh: Mesh; normal: Vector3 }[] = []
  const addFace = (pts: Vector3[]) => {
    const { geom, normal } = faceGeometry(pts)
    const mesh = new Mesh(geom, faceMat)
    mesh.add(gradientEdges(geom, edgeMat))
    faces.push({ mesh, normal })
    group.add(mesh)
  }
  for (let i = 0; i < 6; i++) {
    const j = (i + 1) % 6
    addFace([apexT, topHex[i], topHex[j]])
    addFace([apexB, botHex[j], botHex[i]])
    addFace([topHex[i], botHex[i], botHex[j], topHex[j]])
  }

  // Interior contents.
  const ptsGeom = new BufferGeometry()
  const ptsPos = new Float32Array(INTERIOR_3D.length * 3)
  const ptsCol = new Float32Array(INTERIOR_3D.length * 3)
  const c = new Color()
  INTERIOR_3D.forEach((q, i) => {
    ptsPos.set(q, i * 3)
    c.lerpColors(PURPLE, CYAN, i / (INTERIOR_3D.length - 1)).lerp(new Color("#ffffff"), 0.55)
    ptsCol.set([c.r, c.g, c.b], i * 3)
  })
  ptsGeom.setAttribute("position", new BufferAttribute(ptsPos, 3))
  ptsGeom.setAttribute("color", new BufferAttribute(ptsCol, 3))
  const ptsMat = new PointsMaterial({
    size: 0.11,
    map: glowSprite("rgba(255,255,255,0.95)"),
    vertexColors: true,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: AdditiveBlending,
  })
  const interior = new Points(ptsGeom, ptsMat)
  group.add(interior)

  // Soft fresnel shell.
  const shellMat = new ShaderMaterial({
    vertexShader: FACE_VERT,
    fragmentShader: SHELL_FRAG,
    uniforms: {
      uA: { value: PURPLE.clone() },
      uB: { value: CYAN.clone() },
      uAlpha: { value: 1 },
      uHue: { value: 0.5 },
    },
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: 1, // BackSide
  })
  const shellGeom = new SphereGeometry(1.3, 28, 18)
  const shell = new Mesh(shellGeom, shellMat)
  group.add(shell)

  function update(pose: PoseIn, t: number, spin: number): void {
    const visible = pose.alpha * pose.formed > 0.02
    group.visible = visible
    if (!visible) return
    group.position.set(pose.x, pose.y, 0)
    const s = pose.scale * (0.35 + 0.65 * pose.formed)
    group.scale.set(s * (1 - pose.flatten * 0.32), s * (1 - pose.flatten * 0.8), s * (1 - pose.flatten * 0.32))
    group.rotation.set(0.42 + Math.sin(t * 0.22) * 0.03, spin, 0.06)
    const alpha = pose.alpha * pose.formed
    faceMat.uniforms.uAlpha.value = alpha
    faceMat.uniforms.uHue.value = pose.hue
    shellMat.uniforms.uAlpha.value = alpha * (1 - pose.flatten)
    shellMat.uniforms.uHue.value = pose.hue
    // Facets separate calmly; edges cool down as the interior takes the stage.
    edgeMat.opacity = 0.7 * alpha * (1 - pose.open * 0.55)
    for (const f of faces) {
      f.mesh.position.copy(f.normal).multiplyScalar(pose.open * 0.24)
    }
    interior.rotation.y = t * 0.11
    const spreadI = 0.72 + pose.open * 0.5
    interior.scale.setScalar(spreadI)
    ptsMat.opacity = 0.95 * alpha * (0.3 + 0.7 * pose.open) * (1 - pose.flatten)
    ptsMat.size = 0.09 * (1 + pose.open * 0.9)
  }

  function dispose(): void {
    for (const f of faces) {
      f.mesh.geometry.dispose()
      f.mesh.children.forEach((ch) => {
        const ls = ch as LineSegments
        ls.geometry.dispose()
      })
    }
    ptsGeom.dispose()
    shellGeom.dispose()
    faceMat.dispose()
    edgeMat.dispose()
    ptsMat.map?.dispose()
    ptsMat.dispose()
    shellMat.dispose()
  }

  return { group, update, dispose }
}

export type { NotePose }
