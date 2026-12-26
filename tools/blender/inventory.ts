/** Run with bun tools/blender/inventory.ts to audit the entire shared library. */
import { existsSync, readFileSync } from "node:fs"
import { CATALOG } from "../../src/domain/catalog"
import { DEMO_VIEWS, demoFor } from "../../src/domain/demos"
import { PLAN_TEMPLATES } from "../../src/domain/templates"

const trainer = readFileSync(new URL("./trainer.py", import.meta.url), "utf8")
const registry = trainer.split("EXERCISES = {")[1]?.split("\n}")[0] ?? ""
const modelled = new Set([...registry.matchAll(/"([a-z0-9-]+)":/g)].map((match) => match[1]))
const planned = new Set(PLAN_TEMPLATES.flatMap((template) => template.plan.days.flatMap((day) => day.exercises.map((item) => item.exercise))))

const entries = CATALOG.map((entry) => {
  const demo = demoFor(entry.slug)

  const available = demo?.views.every((view) =>
    ["mp4", "webp"].every((extension) => existsSync(new URL(`../../public/exercises/${entry.slug}${DEMO_VIEWS[view]}.${extension}`, import.meta.url))),
  ) ?? false

  return {
    slug: entry.slug,
    program: planned.has(entry.name),
    status: available ? "rendered" : modelled.has(entry.slug) ? "modelled; needs review/render" : "needs modelling",
  }
}).toSorted((a, b) => Number(b.program) - Number(a.program))

if (process.argv.includes("--json")) console.log(JSON.stringify(entries, null, 2))
else {
  for (const entry of entries) console.log(`${entry.status.padEnd(30)} ${entry.program ? "program" : "library"} ${entry.slug}`)
  console.log(`\n${entries.filter((entry) => entry.status === "rendered").length}/${entries.length} exercises have registered assets.`)
}
