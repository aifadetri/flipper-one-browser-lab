// SPDX-License-Identifier: MIT
import {Decompress} from 'fzstd';
import {sha256} from '@noble/hashes/sha2.js';

self.onmessage = async ({data:{file,catalog}}) => {
  const id=crypto.randomUUID(), name=id+'.img';
  let dir, disk, committed=false, outcome;
  try {
    dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('flipper-firmware',{create:true});
    disk=await (await dir.getFileHandle(name,{create:true})).createSyncAccessHandle();
    const signature=new Uint8Array(await file.slice(0,4).arrayBuffer());
    const zipped=signature[0]===0x28 && signature[1]===0xb5 && signature[2]===0x2f && signature[3]===0xfd;
    if (/\.zst$/i.test(file.name) && !zipped) throw Error('Неверный заголовок Zstandard');
    const hash=sha256.create();
    const start=performance.now();
    let offset=0, inputBytes=0, last=start-500;
    function write(bytes) {
      if(offset+bytes.length>32*1024**3)throw Error('Распакованный образ превышает 32 ГиБ');
      let written=0;
      while(written<bytes.length){
        const n=disk.write(bytes.subarray(written),{at:offset});
        if(!n)throw Error('Для записи образа не хватило места');
        offset+=n;written+=n;
      }
    }
    const dec=zipped ? new Decompress(write) : null;
    const reader=file.stream().getReader();
    try {
      for(;;) {
        const {value,done}=await reader.read(); if(done)break;
        inputBytes+=value.length;hash.update(value);
        if(dec)dec.push(value);else write(value);
        if(performance.now()-last>=220){postMessage({type:'progress',read:inputBytes,total:file.size,output:offset});last=performance.now();}
      }
      dec?.push(new Uint8Array(),true);
    } finally {reader.releaseLock();}
    if(inputBytes!==file.size || offset<512 || offset%512)throw Error('Размер образа должен быть кратен 512 байтам');
    const checksum=Array.from(hash.digest(),b=>b.toString(16).padStart(2,'0')).join('');
    const official=catalog.find(item=>item.sha256===checksum);
    const number=/^debian-\d+-flipper-one-(\d+)\.img\.zst$/i.exec(file.name)?.[1];
    if(number && catalog.some(i=>i.build===Number(number)) && official?.build!==Number(number))throw Error('SHA-256 файла отличается от официального манифеста');
    const record={id,name:file.name,size:offset,sha256:checksum,build:official?.build || null};
    disk.flush();disk.close();disk=null;
    const meta=await (await dir.getFileHandle(id+'.entry.json',{create:true})).createWritable();
    await meta.write(JSON.stringify(record));await meta.close();committed=true;
    outcome={type:'complete',record};
  } catch(e) {outcome={type:'error',error:e.name==='QuotaExceededError'?'Хранилище браузера заполнено':e.message};}
  finally {
    disk?.close();
    if(!committed && dir){
      await dir.removeEntry(name).catch(()=>{});await dir.removeEntry(id+'.entry.json').catch(()=>{});
    }
    postMessage(outcome);self.close();
  }
};
