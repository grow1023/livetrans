import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const SW_BUILD_LINE = "const BUILD = { id: 'dev', files: [] };";
const SHELL_FILES = ['index.html', 'caption.html', 'manifest.json', 'favicon.svg', 'pcm-worklet.js'];

/** Writes the files of this build into sw.js. The id is a hash of their content, so a changed file makes a new build. */
const offlineFiles = () => ({
  name: 'offline-files',
  apply: 'build',
  writeBundle({ dir }, bundle) {
    // Scripts, styles, and the flags of the first screen. The other flags are stored when they are shown.
    const built = Object.keys(bundle).filter((name) => /^assets\/(.+\.(js|css)|(kr|jp|us)-[^/]+\.svg)$/.test(name)).sort();
    const files = [...SHELL_FILES, ...built];
    const hash = createHash('sha256');
    for (const file of files) hash.update(file).update(readFileSync(join(dir, file)));
    const build = { id: hash.digest('hex').slice(0, 12), files: files.map((file) => (file === 'index.html' ? '/' : `/${file}`)) };
    const worker = readFileSync(join(dir, 'sw.js'), 'utf8');
    if (!worker.includes(SW_BUILD_LINE)) throw new Error('sw.js has no BUILD line to fill in');
    writeFileSync(join(dir, 'sw.js'), worker.replace(SW_BUILD_LINE, () => `const BUILD = ${JSON.stringify(build)};`));
  },
});

/** Allows only the inline scripts of the page itself. The header needs 'unsafe-inline', but the browser obeys both policies. */
const inlineScriptPolicy = () => ({
  name: 'inline-script-policy',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler: (html) => {
      const hashes = [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
        .map(([, code]) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`);
      const content = ["script-src 'self'", ...hashes].join(' ');
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }];
    },
  },
});

export default defineConfig(({ mode }) => {
  const useHttps = process.env.VITE_HTTPS === '1';
  const apiTarget = process.env.VITE_API_TARGET || 'http://127.0.0.1:5174';

  return {
    plugins: [offlineFiles(), inlineScriptPolicy(), ...(useHttps ? [basicSsl()] : [])],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      assetsInlineLimit: 0, // else hundreds of flags make the style sheet six times larger
      rollupOptions: {
        input: {
          main: resolve(__dirname, 'index.html'),
          caption: resolve(__dirname, 'caption.html'),
        },
      },
    },
    server: {
      port: 5173,
      strictPort: false,
      https: useHttps,
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: false, // server.js compares the host with the Origin of the page
        },
        '/mock-live': {
          target: apiTarget.replace(/^http/, 'ws'),
          ws: true,
        },
      },
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.js'],
      testTimeout: 15000,
    },
  };
});
