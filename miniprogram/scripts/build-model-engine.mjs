import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('..', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const threePackage = JSON.parse(await readFile(resolve(dirname(require.resolve('three')), '../package.json'), 'utf8'));
const profile = JSON.parse(await readFile(resolve(root, 'src/config/model-render-profile.json'), 'utf8'));
if (threePackage.version !== '0.186.1' || profile.engine?.version !== threePackage.version) throw new Error('Three.js and approved lighting profile must both use 0.186.1');
for (const [stem, type, size] of [['room-environment', profile.settings.environment.type, 256], ['studio-map', 'RoomEnvironment', 128]]) {
  const environment = JSON.parse(await readFile(resolve(root, `src/package-model/three/${stem}.json`), 'utf8'));
  const remote = stem === 'studio-map';
  const compressedEnvironment = await readFile(resolve(root, remote ? 'scripts/studio-map.bin' : `src/package-model/wxcomponents/three-scene/${stem}.bin`));
  const rawEnvironment = inflateSync(compressedEnvironment, { maxOutputLength: 6291456 });
  if (environment.version !== 1 || environment.three !== threePackage.version
    || environment.environment !== type || environment.sigma !== profile.settings.environment.sigma
    || environment.size !== size || environment.width !== size * 3 || environment.height !== size * 4
    || environment.rawBytes !== rawEnvironment.length || environment.compressedBytes !== compressedEnvironment.length
    || (remote && environment.compressedSha256 !== createHash('sha256').update(compressedEnvironment).digest('hex'))
    || environment.sha256 !== createHash('sha256').update(rawEnvironment).digest('hex')) {
    throw new Error('Precomputed studio environment does not match its source profile or checksum');
  }
}
const output = resolve(root, 'src/package-model/wxcomponents/three-scene/engine.cjs.js');
const result = await build({
  absWorkingDir: root, entryPoints: ['src/package-model/three/entry.js'], outfile: output,
  bundle: true, minify: true, write: false, metafile: true, format: 'cjs', platform: 'browser', target: 'es2020',
  inject: [resolve(root, 'src/package-model/three/wx-platform.js')],
  plugins: [{ name:'proof-png', setup(builder) {
    // UPNG's UMD probe sees no global require in a compiled miniapp.
    // Bind the bundled inflater instead of falling back to window.pako.
    builder.onLoad({ filter:/[\\/]upng-js[\\/]UPNG\.js$/ }, async ({path}) => {
      const source = await readFile(path, 'utf8');
      const probe = 'if (typeof require == "function") {pako = require("pako");}  else {pako = window.pako;}';
      if (!source.includes(probe)) throw Error('Unexpected UPNG loader');
      return { contents:source.replace(probe, 'pako = require("pako/lib/inflate.js");') };
    });
  } }],
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
});
const bytes = result.outputFiles[0].contents;
if (bytes.length > 1600000) throw new Error('Native Three engine exceeds its subpackage size budget');
await mkdir(resolve(root, '.tmp'), { recursive: true });
await mkdir(resolve(root, 'src/package-model/wxcomponents/three-scene'), { recursive: true });
const previous = await readFile(output).catch(() => null);
if (!previous || !previous.equals(bytes)) await writeFile(output, bytes);
await writeFile(resolve(root, '.tmp/three-engine-meta.json'), JSON.stringify(result.metafile, null, 2));
console.log(`Native Three.js ${threePackage.version}: ${bytes.length} bytes in package-model`);
