import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api requests go to the Flask backend on port 5001
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { "/api": "http://127.0.0.1:5001" },
  },
});
