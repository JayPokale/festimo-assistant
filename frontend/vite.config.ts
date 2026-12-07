import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";

// Build-time authorship/version stamp for the About page + console attribution.
// Read from git (best-effort) and package.json; never fails the build.
function stamp(cmd: string, fallback: string): string {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || fallback;
  } catch {
    return fallback;
  }
}
function pkgVersion(): string {
  try {
    return JSON.parse(readFileSync(path.resolve(__dirname, "package.json"), "utf8")).version || "0.1.0";
  } catch {
    return "0.1.0";
  }
}

// override with BACKEND_URL=http://localhost:8020 npm run dev
const BACKEND = process.env.BACKEND_URL || "http://localhost:8000";

// Dev server proxies API calls to the FastAPI backend on :8000 so the SPA and
// the API share an origin (no CORS). Build output (dist/) is served by FastAPI.
export default defineConfig({
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkgVersion()),
    "import.meta.env.VITE_GIT_COMMIT": JSON.stringify(stamp("git rev-parse --short HEAD", "unknown")),
    "import.meta.env.VITE_BUILD_DATE": JSON.stringify(stamp("git log -1 --format=%cs", "unknown")),
  },
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(__dirname, "./src") },
  },
  server: {
    port: 5173,
    proxy: {
      "/query": BACKEND,
      "/api": BACKEND,
      "/health": BACKEND,
      "/metrics": BACKEND,
      // email one-click links (/v/{gid}/{token}); a regex so /vite… dev paths never match
      "^/v/.*": BACKEND,
    },
  },
  build: { outDir: "dist" },
});
