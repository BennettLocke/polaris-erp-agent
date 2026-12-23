import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../', import.meta.url));
const out = 'dist/design-test/mp-weixin';
function run(args, extra) {
  execFileSync(process.execPath, args, { cwd, stdio:'inherit', env:{ ...process.env, ...extra } });
}
run(['scripts/build-model-engine.mjs']);
run(['node_modules/@dcloudio/vite-plugin-uni/bin/uni.js','build','-p','mp-weixin','--outDir',out], { SJ_DESIGN_TEST:'1' });
run(['scripts/verify-model-package.mjs'], { UNI_OUTPUT_DIR:out });
