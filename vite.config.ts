import { defineConfig } from "vite";

export default defineConfig({
  server: {
    // The page asks LM Studio (running on this Mac) to name magnets. Forwarding through the
    // dev server avoids the browser blocking a request to a different local port.
    proxy: {
      // The magnet finder helper (magnet_finder/server.py), which runs Segment Anything on this Mac.
      "/magnet-finder": { target: "http://localhost:5198", rewrite: (path) => path.replace(/^\/magnet-finder/, "") },
      "/lmstudio": { target: "http://localhost:1234", changeOrigin: true, rewrite: (path) => path.replace(/^\/lmstudio/, "") },
    },
  },
});
