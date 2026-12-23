// Builds one gym3d piece and writes it for Blender: <out>/<piece>.glb and <out>/<piece>.json.
//
//   bun tools/mannequin/gym3d/export.mjs <gym3d checkout> <piece> <out> [options as JSON]
//
// gym3d (https://github.com/devteamdrew/gym3d, MIT, see LICENSE here) makes every piece in code, so
// there is no model file to import. This merges a piece's meshes into one per moving part and finish
// slot. Each part is a node of its own, in the piece's rest pose, so animate.py can move it. What a
// part does (where a cable leaves its pulley, how far the bar travels) goes in the JSON, in the same
// coordinates the GLB has once Blender has imported it: metres, Z up, (x, -z, y) of gym3d's.
import { mkdirSync, writeFileSync } from "node:fs"
import path from "node:path"

const [checkout, piece, out, optionsText = "{}"] = process.argv.slice(2)

if (!out) {
  console.error("Usage: export.mjs <gym3d checkout> <piece> <out> [options]")
  process.exit(2)
}

const root = path.resolve(checkout)
const load = (id) => import(Bun.resolveSync(id, root))
const source = (file) => import(path.join(root, "src", file))
const THREE = await load("three")
const { GLTFExporter } = await load("three/addons/exporters/GLTFExporter.js")
const { mergeGeometries } = await load("three/addons/utils/BufferGeometryUtils.js")
const options = JSON.parse(optionsText)

// GLTFExporter writes its binary through the browser's FileReader, which bun does not have.
globalThis.FileReader ??= class {
  readAsArrayBuffer(blob) {
    blob.arrayBuffer().then((buffer) => {
      this.result = buffer
      this.onloadend()
    })
  }
}

const toBlender = (v) => [v.x, -v.z, v.y]

/** One entry per piece: how to build it, which moving part a mesh belongs to, and what drives the parts. */
const PIECES = {
  "olympic-flat-bench": {
    build: (asset) => asset.build(options),
    part: (mesh) => (mesh.name.startsWith("pad") ? "pad" : "frame"),
    describe: (model) => ({ padTop: toBlender(model.userData.anchors.padTop) }),
  },
  "olympic-barbell": {
    // A bar loaded with iron-plates through gym3d's own plate loader: options.plates, inside out, each side.
    build: async (asset) => {
      const { plates = [], units = "kg", ...rest } = options
      const bar = asset.build({ knurlMarks: "none", ...rest })
      const { barbellMounts, loadPlates } = await source("assets/_shared/plate-loading.js")
      const sides = barbellMounts(bar)

      for (const mount of Array.isArray(sides) ? sides : Object.values(sides)) {
        const { rejected = [] } = loadPlates(mount, plates, { units, spin: 0, collar: plates.length ? "spring" : undefined }) ?? {}

        if (rejected.length) throw new Error(`Plates do not fit: ${JSON.stringify(rejected)}`)
      }

      return bar
    },
    // The shaft keeps its thickness whatever the figure's scale, because the hands are made for it.
    part: (mesh) => (/plate|insert|numbers/.test(mesh.name) ? "plates" : "bar"),
    describe: async () => {
      const { VARIANTS } = await source("assets/olympic-barbell/index.js")
      const { plateSpec } = await source("assets/iron-plates/index.js")
      const variant = VARIANTS[options.variant ?? "mens20"]
      const plates = (options.plates ?? []).map((weight) => plateSpec(weight, options.units ?? "kg", "rubber"))

      return {
        shaftRadius: variant.shaftD / 2,
        inner: variant.innerCollars / 2,
        half: variant.overall / 2,
        flange: variant.flange,
        plateRadius: Math.max(0.034, ...plates.map((plate) => plate.D / 2)),
        plateThickness: plates.reduce((sum, plate) => sum + plate.T, 0),
      }
    },
  },
  "lat-pulldown": {
    build: (asset) => {
      // The bar's grips are scaled to the shaft our closed fists are sculpted round (see animate.py).
      if (options.gripRadius) {
        asset.DIM.bar.gripR = options.gripRadius
        asset.DIM.bar.r = options.gripRadius - 0.0025
      }

      if (options.barDrop) asset.DIM.bar.drop = options.barDrop

      return asset.build({ ...options, pull: 0 })
    },
    // The numbered labels are too small to read and only add triangles.
    part: (mesh) => {
      if (/digit|label/.test(mesh.name) || mesh.name === "cable") return null

      if (mesh.name.startsWith("lat bar")) return "bar"

      if (/^(lifted|selector pin)/.test(mesh.name)) return "lifted"

      if (/^(seat pad|thigh roller)/.test(mesh.name)) return mesh.name.startsWith("seat") ? "seat" : "rollers"

      if (/pulley sheave/.test(mesh.name)) return mesh.name.startsWith("P1") ? "front sheave" : "tower sheave"

      return "frame"
    },
    // The stack is one mesh; the plates above the pin are the ones that rise.
    split: (mesh, model) => {
      const plateOf = mesh.userData.plateOf

      if (!plateOf) return null
      const chosen = model.userData.selectedPlate

      return (vertex) => (plateOf[vertex] >= 1 && plateOf[vertex] <= chosen ? "lifted" : "frame")
    },
    describe: (model, asset) => {
      const { bar, p1, p2, cable, stack } = asset.DIM
      const rest = model.userData.cableRoute
      const angle = (bar.drop * Math.PI) / 180

      return {
        eye: [0, -(p1.z + p1.r), bar.anchorY],
        hang: bar.hang, // the straight middle of the bar below the eye
        gripRadius: bar.gripR,
        // The angled end: where it starts, which way it runs, and the stretch of it covered by the grip.
        bend: bar.half,
        drop: angle,
        shaftRadius: bar.r,
        endLength: bar.endLen,
        travel: bar.travel,
        cableRadius: cable.d / 2,
        front: { centre: [0, -p1.z, p1.y], radius: p1.r },
        tower: { centre: [0, -p2.z, p2.y], radius: p2.r },
        stem: [0, -stack.z, stack.anchor],
        restLength: rest.restLength,
      }
    },
  },
}

const recipe = PIECES[piece]

if (!recipe) {
  console.error(`No recipe for ${piece}. Add one to PIECES in ${import.meta.path}.`)
  process.exit(2)
}

const asset = await source(`assets/${piece}/index.js`)
const model = await recipe.build(asset)

model.updateMatrixWorld(true)

const groups = new Map()

const add = (part, slot, geometry) => {
  const key = `${part}:${slot}`

  if (!groups.has(key)) groups.set(key, { part, slot, list: [] })
  groups.get(key).list.push(geometry)
}

/** Position and normal only, in the piece's frame, with an index. */
function plain(geometry, matrix) {
  const copy = new THREE.BufferGeometry()
  copy.setAttribute("position", new THREE.Float32BufferAttribute(Float32Array.from(geometry.attributes.position.array), 3))
  copy.setAttribute("normal", new THREE.Float32BufferAttribute(Float32Array.from(geometry.attributes.normal.array), 3))
  copy.setIndex(geometry.index ? [...geometry.index.array] : [...Array(geometry.attributes.position.count).keys()])
  copy.applyMatrix4(matrix)

  if (matrix.determinant() < 0) {
    const index = copy.index.array

    for (let i = 0; i < index.length; i += 3) [index[i], index[i + 1]] = [index[i + 1], index[i]]
  }

  return copy
}

const toModel = model.matrixWorld.clone().invert()

model.traverse((mesh) => {
  if (!mesh.isMesh || !mesh.visible) return
  const part = recipe.part(mesh)

  if (part === null) return
  const slot = mesh.userData.finishSlot ?? "frame"
  const matrices = []

  if (mesh.isInstancedMesh) {
    for (let i = 0; i < mesh.count; i++) {
      const instance = new THREE.Matrix4()
      mesh.getMatrixAt(i, instance)
      matrices.push(mesh.matrixWorld.clone().multiply(instance))
    }
  } else matrices.push(mesh.matrixWorld)

  for (const matrix of matrices) {
    const geometry = plain(mesh.geometry, toModel.clone().multiply(matrix))
    const partOf = recipe.split?.(mesh, model)

    if (!partOf) {
      add(part, slot, geometry)
      continue
    }

    const index = geometry.index.array
    const sorted = {}

    for (let i = 0; i < index.length; i += 3) (sorted[partOf(index[i])] ??= []).push(index[i], index[i + 1], index[i + 2])

    for (const [name, triangles] of Object.entries(sorted)) {
      const half = geometry.clone()
      half.setIndex(triangles)
      add(name, slot, half)
    }
  }
})

const scene = new THREE.Scene()
let triangles = 0

for (const { part, slot, list } of groups.values()) {
  const geometry = mergeGeometries(list)
  triangles += geometry.index.count / 3
  const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ name: slot }))
  mesh.name = `${part}:${slot}`
  mesh.userData = { part, slot }
  scene.add(mesh)
}

mkdirSync(out, { recursive: true })

const buffer = await new GLTFExporter().parseAsync(scene, { binary: true })

writeFileSync(path.join(out, `${piece}.glb`), Buffer.from(buffer))

writeFileSync(path.join(out, `${piece}.json`), JSON.stringify(await recipe.describe(model, asset), null, 2))

console.log(`${piece}: ${[...groups.keys()].join(", ")} (${Math.round(triangles)} triangles, ${Math.round(buffer.byteLength / 1024)} KB)`)
