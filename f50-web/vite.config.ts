import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, type Plugin } from "vite";

const pkg = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

function appVersionManifest(buildTime: string, version: string): Plugin {
  const payload = `${JSON.stringify({ build: buildTime, version })}\n`;
  return {
    name: "app-version-manifest",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "app-version.json",
        source: payload,
      });
    },
  };
}

const headers = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
};

// The device the dev server talks to (its uhttpd: /ubus JSON-RPC and /cgi-bin/cgi-upload). F50_DEVICE overrides it.
const device = process.env.F50_DEVICE ?? "http://192.168.0.1";

export default defineConfig(() => {
  // Evaluated by Vite at build time, not when a visitor opens the page.
  const buildTime = new Date().toISOString();

  return {
    base: "/",
    build: { assetsDir: "assets/f50-web" },
    plugins: [react(), tailwindcss(), appVersionManifest(buildTime, pkg.version)],
    resolve: {
      alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
    },
    define: {
      "import.meta.env.VITE_BUILD_TIME": JSON.stringify(buildTime),
    },
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      open: false,
      headers,
      proxy: {
        "/ubus": { target: device, changeOrigin: true },
        "/cgi-bin": { target: device, changeOrigin: true },
      },
    },
    preview: { headers },
  };
});
