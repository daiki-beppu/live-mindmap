/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";

const port = () => process.env.LIVE_MINDMAP_PORT ?? "4319";
const headers = { "Content-Security-Policy": "connect-src 'self'" };

export const devServerConfig = () => {
  const targetPort = port();
  return { headers, proxy: { "/ws": { target: `ws://127.0.0.1:${targetPort}`, ws: true }, "/session/self-pause": { target: `http://127.0.0.1:${targetPort}` }, "/session/speaker-name": { target: `http://127.0.0.1:${targetPort}` }, "/session/reframe": { target: `http://127.0.0.1:${targetPort}` }, "/session/reframe-voice": { target: `http://127.0.0.1:${targetPort}` }, "/session/blindspot-reject": { target: `http://127.0.0.1:${targetPort}` } } };
};
export const previewServerConfig = { headers };

const IT = "**/*.it.test.?(c|m)[jt]s?(x)";
const HEAVY = "**/*.heavy.test.?(c|m)[jt]s?(x)";

export default defineConfig({
  test: {
    projects: [
      { extends: true, test: { name: "unit", isolate: false, exclude: [...configDefaults.exclude, IT, HEAVY] } },
      { extends: true, test: { name: "it", include: [IT] } },
      { extends: true, test: { name: "heavy", include: [HEAVY] } },
    ],
  },
  server: devServerConfig(),
  preview: previewServerConfig,
});
