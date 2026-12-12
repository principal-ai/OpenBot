import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "../src"),
      // The package's `module` field names a file it does not ship, so point at the one it does.
      "@principal-ai/file-city-builder": path.resolve(
        __dirname,
        "../node_modules/@principal-ai/file-city-builder/dist/index.js",
      ),
    },
  },
});
