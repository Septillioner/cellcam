import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const backendHost = process.env.TP_HOST || "127.0.0.1";
const backendPort = process.env.TP_PORT || "8888";
const devPort = Number(process.env.VITE_PORT || "5173");

export default defineConfig({
  plugins: [react()],
  base: "/",
  server: {
    port: devPort,
    proxy: {
      "/api": `http://${backendHost}:${backendPort}`,
    },
  },
});
