import { defineConfig, type Plugin } from "vite";

/** The main page's map code is asked for by other code, and its worker by that. Named in the page itself, they all start at once. */
const early: Plugin = {
  name: "early",
  apply: "build",
  transformIndexHtml: {
    order: "post",
    handler: (_, { bundle }) => {
      const files = Object.values(bundle ?? {});
      const chunks = files.flatMap((f) => (f.type === "chunk" ? [f] : []));
      const map = chunks.find((c) => c.facadeModuleId?.endsWith("/src/street/street.ts"));
      const worker = files.find((f) => /maplibre-gl-worker.*\.mjs$/.test(f.fileName));
      if (!map || !worker) throw new Error("The street map's files have other names now");
      const entry = chunks.find((c) => c.isEntry);
      const scripts = [map.fileName, ...map.imports, ...chunks.filter((c) => c.facadeModuleId?.endsWith("/src/street/tiles.ts")).map((c) => c.fileName)].filter((f) => f !== entry?.fileName);
      const link = (attrs: Record<string, string | boolean>) => ({ tag: "link", attrs, injectTo: "head" as const });
      return [
        ...[...new Set(scripts)].map((f) => link({ rel: "modulepreload", crossorigin: true, href: `./${f}` })),
        ...[...(map.viteMetadata?.importedCss ?? [])].map((f) => link({ rel: "preload", as: "style", crossorigin: true, href: `./${f}` })),
        link({ rel: "preload", as: "fetch", crossorigin: true, href: `./${worker.fileName}` }),
      ];
    },
  },
};

export default defineConfig({
  plugins: [early],
  base: "./",
  // Watching the pipeline's thousands of files kept a processor busy all day.
  server: { port: 5199, strictPort: true, watch: { ignored: ["**/.venv/**", "**/data-cache/**", "**/shots/**", "**/dist/**", "**/public/data/**"] } },
  preview: { port: 5198, strictPort: true },
  build: { target: "es2022", chunkSizeWarningLimit: 900 },
  worker: { format: "es" },
});
