import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import { profilePlugin } from './scripts/profile-server.mjs';
import { proofPlugin } from './scripts/proof-server.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
export default defineConfig({
  plugins: [profilePlugin(root),proofPlugin()],
  server: { host: '127.0.0.1', port: 5188, strictPort: true, allowedHosts: ['127.0.0.1', 'localhost'] },
});
