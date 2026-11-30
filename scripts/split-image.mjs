import {readFile,writeFile,mkdir,readdir,unlink} from 'node:fs/promises';import{createHash}from'node:crypto';
const image=process.argv[2];if(!image)throw Error('Usage: node scripts/split-image.mjs /path/to/image.erofs');
const directory=process.argv[3]||'dist/assets';
const bytes=await readFile(image),chunkSize=16*1024*1024,chunks=[];await mkdir(directory,{recursive:true});
for(const f of await readdir(directory))if(/^root-\d+\.bin$/.test(f))await unlink(directory+'/'+f);
for(let off=0;off<bytes.length;off+=chunkSize){const b=bytes.subarray(off,off+chunkSize),file=`root-${chunks.length}.bin`;await writeFile(directory+'/'+file,b);chunks.push({file,size:b.length,sha256:createHash('sha256').update(b).digest('hex')});}
await writeFile(directory+'/disk.json',JSON.stringify({size:bytes.length,chunkSize,chunks}));
