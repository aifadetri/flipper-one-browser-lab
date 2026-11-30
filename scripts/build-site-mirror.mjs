// The public image chunks exceed the single-archive allowance of this host.
import {cp,mkdir,readFile,writeFile} from 'node:fs/promises';
import {basename} from 'node:path';
await mkdir('out',{recursive:true});
await cp('dist','out',{recursive:true,filter:path=>!/^root-\d+\.bin$/.test(basename(path))});
const src=await readFile('dist/lab-config.js','utf8');
await writeFile('out/lab-config.js',src.replace('new URL("./assets/", import.meta.url).href','"https://aifadetri.github.io/flipper-one-browser-lab/assets/"'));
