/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from 'vite';
import type { ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // engine: the Game Engine API. server: the Witching Hour backend in /backend.
  const proxy: Record<string, ProxyOptions> =
    env.VITE_GAME_MODE === 'engine'
      ? {
          '/api': { target: process.env.WH_ENGINE_URL ?? 'http://localhost:5003', changeOrigin: true },
          '/livecrashhub': { target: process.env.WH_ENGINE_URL ?? 'http://localhost:5003', changeOrigin: true, ws: true },
        }
      : {
          '/api': { target: process.env.WH_BACKEND_URL ?? 'http://localhost:5080', changeOrigin: true },
          '/hubs': { target: process.env.WH_BACKEND_URL ?? 'http://localhost:5080', changeOrigin: true, ws: true },
        };

  return {
    plugins: [react()],
    server: { port: 5173, proxy },
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts'],
    },
  };
});
