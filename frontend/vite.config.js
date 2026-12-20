import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

function devServer() {
  // loadEnv also imports NODE_ENV. Keep Edge's local settings out of production builds.
  const edge = loadEnv("development", fileURLToPath(new URL("../edge", import.meta.url)), ["HTTP_PORT", "PUBLIC_ORIGIN"]);
  const port = edge.HTTP_PORT || "8080";

  return {
    proxy: {
      "/api": {
        target: process.env.EDGE_API_TARGET || `http://127.0.0.1:${port}`,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (proxyRequest) => {
            proxyRequest.setHeader("Origin", process.env.EDGE_PUBLIC_ORIGIN || edge.PUBLIC_ORIGIN || `http://localhost:${port}`);
          });
        },
      },
    },
  };
}

export default defineConfig(({ command }) => ({
  plugins: [react()],
  server: command === "serve" ? devServer() : undefined,
}));
