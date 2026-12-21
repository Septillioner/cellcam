import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backendHost = process.env.TP_HOST || "127.0.0.1";
const backendPort = process.env.TP_PORT || "8888";
const devPort = Number(process.env.VITE_PORT || "5173");
const frontendRoot = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  base: "/",
  resolve: {
    alias: {
      react: path.resolve(frontendRoot, "node_modules/react"),
      "react-dom": path.resolve(frontendRoot, "node_modules/react-dom"),
      "react/jsx-runtime": path.resolve(frontendRoot, "node_modules/react/jsx-runtime"),
      "lucide-react": path.resolve(frontendRoot, "node_modules/lucide-react"),
    },
  },
  server: {
    port: devPort,
    fs: { allow: [".."] },
    proxy: {
      "/api": `http://${backendHost}:${backendPort}`,
    },
  },
});
