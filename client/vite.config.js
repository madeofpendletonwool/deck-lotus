import { defineConfig } from 'vite';

// The icon package lists each font in four formats. Every browser that runs this app reads woff2,
// and the other three would add 10 MB to the build.
const woff2Only = {
  name: 'woff2-only',
  enforce: 'pre',
  transform(code, id) {
    if (!/@phosphor-icons\/web\/.*\.css/.test(id)) return null;
    return code.replace(/src:\s*(url\("[^"]+\.woff2"\) format\("woff2"\))[^;]*;/g, 'src: $1;');
  },
};

export default defineConfig({
  plugins: [woff2Only],
  server: {
    port: 5173,
    // The format rules live in ../shared so the server can use them too
    fs: { allow: ['..'] },
    proxy: {
      '/api': {
        target: 'http://localhost:3000',
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Vite 8 bundles with Rolldown and minifies with Oxc by default
    rolldownOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('/src/services/api.js')) return 'vendor';
        },
      },
    },
  },
});
