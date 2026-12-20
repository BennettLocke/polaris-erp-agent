// Runs offline during catalog import, never against client-provided mesh coordinates.
import {readFile, mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {modelLibrary} from './proof-models.mjs';
import {standardLayout} from './design-package.mjs';

const root=await mkdtemp(join(tmpdir(),'design-catalog-'));
try {
  const item=JSON.parse(await (async()=> {
    const chunks=[];
    for await(const c of process.stdin) chunks.push(c);
    return Buffer.concat(chunks).toString();
  })());
  const bytes=await readFile(process.argv[2]);
  const library=modelLibrary(root);
  const {id}=await library.importWebsite(bytes,item);
  const model=await library.get(id);
  const data=await standardLayout(bytes,model,{model:id,mode:item.mode,sides:['front','back']});
  process.stdout.write(JSON.stringify(data));
} finally {
  await rm(root,{recursive:true,force:true});
}
