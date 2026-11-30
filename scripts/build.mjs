import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
await mkdir('dist/vendor',{recursive:true});
await cp('node_modules/unkernel/dist','dist/vendor',{recursive:true});
for(const f of ['main.js','kernel-worker.js','lab-apps.js','test-disks.js'])await cp('src/'+f,'dist/'+f);
for(const f of ['LICENSE','LICENSE-MIT','THIRD-PARTY.md'])await cp('node_modules/unkernel/'+f,'dist/vendor/'+f);

const {build}=await import('esbuild');
await build({entryPoints:['src/desktop.js'],outfile:'dist/desktop.js',bundle:true,format:'esm',platform:'browser',target:'es2022',minify:true,legalComments:'eof'});
await cp('node_modules/@novnc/novnc/LICENSE.txt','dist/vendor/noVNC-LICENSE.txt');
await build({entryPoints:['src/firmware-import.js'],outfile:'dist/firmware-import.js',bundle:true,format:'esm',platform:'browser',target:'es2022',legalComments:'eof'});
await cp('node_modules/fzstd/LICENSE','dist/firmware/fzstd-LICENSE');
await cp('node_modules/@noble/hashes/LICENSE','dist/firmware/noble-LICENSE');
