import { defineConfig } from 'vite';
import uniPlugin from '@dcloudio/vite-plugin-uni';
import { modelComponentPlugin } from './scripts/model-component-plugin.mjs';

const uni = uniPlugin.default || uniPlugin;

export default defineConfig({
  define: {
    __DESIGN_TEST_BASE__: JSON.stringify(process.env.SJ_DESIGN_TEST === '1' ? 'https://ai.513sjbz.com/design-test/' : ''),
  },
  plugins: [uni(), modelComponentPlugin()],
});
