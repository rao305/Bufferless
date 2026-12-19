import { defineConfig } from "vite";

import { mediaServerPlugin } from "./media-server.js";

export default defineConfig({
  plugins: [mediaServerPlugin()],
  build: {
    target: "es2022",
    sourcemap: false,
  },
});
