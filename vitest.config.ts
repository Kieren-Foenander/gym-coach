import reylo from "reylo/vite"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [reylo()],
  resolve: { tsconfigPaths: true },
  test: { include: ["test/**/*.test.ts"] },
})
