import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // 0.0.0.0 + the .vorflux.com allowlist keep the sandbox preview proxy
    // working (it forwards the public hostname in Host/X-Forwarded-Host).
    // Review fix: was allowedHosts:true — now only localhost + the preview
    // domain may reach the dev server; /api/* is additionally gated by the
    // Hono origin/rate/body checks (server/index.ts).
    host: '0.0.0.0',
    allowedHosts: ['localhost', '127.0.0.1', '.vorflux.com'],
    proxy: {
      // All API calls go through the Hono server; API keys live only there.
      '/api': {
        target: 'http://localhost:8787',
        // Forward the browser-facing host so the Hono same-origin check
        // (server/index.ts) can compare it against the Origin header.
        // changeOrigin would rewrite Host to localhost:8787 and break it.
        configure(proxy) {
          proxy.on('proxyReq', (proxyReq, req) => {
            if (req.headers.host) proxyReq.setHeader('x-forwarded-host', req.headers.host);
          });
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
  },
});
