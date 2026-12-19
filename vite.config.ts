import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const PUBLIC_BASE = '/picontrol/';

/** Redirect bare `/picontrol` → `/picontrol/` before Vite's base check.
 * Do not touch deeper paths — that breaks `/@vite/client`, HMR, and source modules.
 */
function redirectPublicBaseSlash(): Plugin {
  const redirect = (
    req: { url?: string },
    res: { statusCode: number; setHeader: (k: string, v: string) => void; end: () => void },
    next: () => void
  ) => {
    const raw = req.url || '/';
    const qIdx = raw.indexOf('?');
    const pathname = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
    const search = qIdx >= 0 ? raw.slice(qIdx) : '';

    if (pathname === '/picontrol') {
      res.statusCode = 308;
      res.setHeader('Location', `/picontrol/${search}`);
      res.end();
      return;
    }

    next();
  };

  return {
    name: 'redirect-public-base-slash',
    configureServer(server) {
      server.middlewares.use(redirect);
    },
    configurePreviewServer(server) {
      server.middlewares.use(redirect);
    },
  };
}

/**
 * Entry CSS (~240KB) is otherwise a render-blocking `<link rel="stylesheet">`.
 * Emit preload only — `onload=` is blocked by CSP `script-src-attr 'none'`.
 * `main.tsx` promotes these links to stylesheets (and noscript keeps a fallback).
 */
function nonBlockingEntryCss(): Plugin {
  return {
    name: 'non-blocking-entry-css',
    apply: 'build',
    enforce: 'post',
    transformIndexHtml(html) {
      return html.replace(/<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi, (tag) => {
        const href = tag.match(/\bhref=["']([^"']+)["']/i)?.[1];
        if (!href || !href.endsWith('.css')) return tag;
        const crossorigin = /\bcrossorigin\b/i.test(tag) ? ' crossorigin' : '';
        return (
          `<link rel="preload" href="${href}" as="style"${crossorigin}>` +
          `<noscript><link rel="stylesheet" href="${href}"${crossorigin}></noscript>`
        );
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), redirectPublicBaseSlash(), nonBlockingEntryCss()],
  // Absolute public prefix. Express also mounts dist at `/picontrol` so Pi/LAN
  // at `/` still loads `/picontrol/assets/*`. Relative `./` breaks deep links and
  // `/picontrol` (no trailing slash) — browser resolves assets to `/assets/*`.
  base: PUBLIC_BASE,
  server: {
    host: true,
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        ws: true,
      },
      '/picontrol/api': {
        target: 'http://127.0.0.1:3000',
        ws: true,
        rewrite: (p) => p.replace(/^\/picontrol/, ''),
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        /**
         * Only share the React runtime across routes.
         * Do NOT dump all node_modules into one `vendor` chunk — that forced
         * lazy deps (react-simple-keyboard) into the entry modulepreload and
         * tanked Lighthouse "unused JavaScript".
         */
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          // Stay with the OnScreenKeyboard lazy chunk — never entry-preload.
          if (id.includes('react-simple-keyboard') || id.includes('/simple-keyboard')) {
            return;
          }
          if (
            /[/\\](react|react-dom|scheduler)[/\\]/.test(id) ||
            id.includes('react-router')
          ) {
            return 'react';
          }
        },
      },
    },
  },
});
