import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  // Watching the pipeline's thousands of files kept a processor busy all day.
  server: { port: 5199, strictPort: true, watch: { ignored: ["**/.venv/**", "**/data-cache/**", "**/shots/**", "**/dist/**", "**/public/data/**"] } },
  preview: { port: 5198, strictPort: true },
  build: { target: "es2022", chunkSizeWarningLimit: 900 },
  worker: { format: "es" },
});
