import { existsSync, statSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { demoFile, demoFor, RENDERED_SLUGS } from "~/domain/demos"

describe("rendered exercise demonstrations", () => {
  it("ships a nonempty video and poster for every registered view", () => {
    for (const slug of RENDERED_SLUGS) {
      const demo = demoFor(slug)

      if (demo === null) throw new Error(`Missing demonstration: ${slug}`)

      for (const view of demo.views) {
        for (const extension of ["mp4", "webp"]) {
          const file = new URL(`../public${demoFile(demo, view)}.${extension}`, import.meta.url)

          expect(existsSync(file), file.pathname).toBe(true)
          expect(statSync(file).size, file.pathname).toBeGreaterThan(0)
        }
      }
    }
  })
})
