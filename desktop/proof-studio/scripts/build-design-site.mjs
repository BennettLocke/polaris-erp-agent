import {build} from 'vite';
await build({configFile:false,root:'design',base:'./',publicDir:false,
  build:{outDir:'../dist/design',emptyOutDir:true}});
