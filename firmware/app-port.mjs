// SPDX-License-Identifier: MIT
const MAX_BYTES = 64 * 1024 * 1024;
const CHUNK_BYTES = 3000;
const OUT = 'virtio-console1-output-bytes';
const IN = 'virtio-console1-input-bytes';
const enc = new TextEncoder();

const messages = {
  INVALID: 'The guest refused the filename or file size.', NO_TRANSFER: 'The guest has no matching transfer.',
  OFFSET: 'The guest received an unexpected file offset.', HASH_ERROR: 'The guest rejected the SHA-256 or size.',
  WRITE_ERROR: 'The guest could not write the app file.', SYNC_ERROR: 'The guest could not sync the app directory.',
  NOT_FOUND: 'The app is missing in the guest.', NO_LAUNCHER: 'The guest has no FlipCTL launcher.',
  REFUSED: 'FlipCTL refused the app.', NOT_RUNNING: 'FlipCTL is not running in this guest.',
  LAUNCH_ERROR: 'FlipCTL could not open the app.', TIMEOUT: 'The guest app port did not reply.'
};
function fault(code) { return Object.assign(new Error(messages[code] || code), { code }); }
function filename(name) {
  const bytes=enc.encode(name);
  if(typeof name!=='string'||!bytes.length||bytes.length>160||/^[. -]|[\x00-\x1f\x7f/\\]| $/.test(name)) throw fault('INVALID');
  return bytes;
}
function makeFrame(op,id,body) {
  const packet=new Uint8Array(12+body.length), view=new DataView(packet.buffer);
  packet.set(enc.encode('F1AP'));packet[4]=op.charCodeAt(0);view.setUint16(6,body.length,true);view.setUint32(8,id,true);packet.set(body,12);
  return packet;
}
function nonce(){return crypto.getRandomValues(new Uint32Array(1))[0] || 1;}

export class GuestAppPort {
  constructor(vm) {
    this.vm=vm;this.requests=new Map();this.buffer='';this.decoder=new TextDecoder();this.closed=false;this.busy=false;
    this.onBytes=bytes=>{
      this.buffer+=this.decoder.decode(bytes,{stream:true});
      if(this.buffer.length>8192){this.buffer='';return;}
      let p;
      while((p=this.buffer.indexOf('\n'))>=0){
        const line=this.buffer.slice(0,p);this.buffer=this.buffer.slice(p+1);
        const match=/^F1AP (\d+) ([A-Z_]+) (\d+)$/.exec(line);if(!match)continue;
        const pending=this.requests.get(Number(match[1]));if(pending)pending({status:match[2],value:Number(match[3])});
      }
    };
    vm.add_listener(OUT,this.onBytes);
  }
  send(op,id,body=new Uint8Array(),timeout=12000) {
    if(this.closed)return Promise.reject(fault('CLOSED'));
    if(this.requests.has(id))return Promise.reject(fault('BUSY'));
    return new Promise((resolve,reject)=>{
      const finish=(response,error)=>{clearTimeout(timer);this.requests.delete(id);if(error)reject(error);else resolve(response);};
      const timer=setTimeout(()=>finish(null,fault('TIMEOUT')),timeout);
      this.requests.set(id,answer=>answer instanceof Error?finish(null,answer):finish(answer));
      try{this.vm.bus.send(IN,makeFrame(op,id,body));}catch(error){finish(null,error);}
    });
  }
  async ready({timeout=4000}={}) {
    const end=Date.now()+timeout; let error;
    do{
      try{const answer=await this.send('H',nonce(),new Uint8Array(),Math.max(1,Math.min(650,end-Date.now())));if(!['FIRMWARE','DIAGNOSTIC'].includes(answer.status))throw fault(answer.status);return {mode:answer.status.toLowerCase(),maxBytes:answer.value};}
      catch(e){if(e.code!=='TIMEOUT')throw e;error=e;}
    }while(Date.now()<end);
    throw error;
  }
  async install(file,{onProgress,signal}={}) {
    if(this.busy)throw fault('BUSY');const name=filename(file.name);if(!Number.isSafeInteger(file.size)||!file.size||file.size>MAX_BYTES)throw fault('INVALID');
    this.busy=true;const id=nonce();let begun=false;
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());signal?.throwIfAborted();
      const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
      const begin=new Uint8Array(36+name.length);new DataView(begin.buffer).setUint32(0,bytes.length,true);begin.set(hash,4);begin.set(name,36);
      let res=await this.send('B',id,begin);if(res.status!=='BEGIN')throw fault(res.status);begun=true;
      onProgress?.(0,bytes.length);
      for(let offset=0;offset<bytes.length;){
        signal?.throwIfAborted();const size=Math.min(CHUNK_BYTES,bytes.length-offset);const chunk=new Uint8Array(4+size);
        new DataView(chunk.buffer).setUint32(0,offset,true);chunk.set(bytes.subarray(offset,offset+size),4);
        res=await this.send('D',id,chunk);if(res.status!=='CHUNK'||res.value!==offset+size)throw fault(res.status==='CHUNK'?'OFFSET':res.status);
        offset=res.value;onProgress?.(offset,bytes.length);
      }
      signal?.throwIfAborted();res=await this.send('F',id,new Uint8Array(),180000);if(res.status!=='SAVED'||res.value!==bytes.length)throw fault(res.status);begun=false;
      return {name:file.name,bytes:bytes.length,sha256:Array.from(hash,b=>b.toString(16).padStart(2,'0')).join('')};
    }finally{
      if(begun&&!this.closed)await this.send('C',id,new Uint8Array(),700).catch(()=>{});
      this.busy=false;
    }
  }
  async openWhenReady(name,{timeout=240000,signal}={}) {
    const deadline=Date.now()+timeout;
    for(;;){
      signal?.throwIfAborted();
      try{return await this.open(name);}catch(e){
        if(e.code!=='NOT_RUNNING'||this.closed||Date.now()>=deadline)throw e;
        await new Promise(resolve=>setTimeout(resolve,2000));
      }
    }
  }
  async open(name) {
    if(this.busy)throw fault('BUSY');const res=await this.send('O',nonce(),filename(name),20000);
    if(res.status!=='OPENED')throw fault(res.status);return {name,status:'opened'};
  }
  close() {
    if(this.closed)return;this.closed=true;this.vm.remove_listener(OUT,this.onBytes);
    for(const done of this.requests.values())done(fault('CLOSED'));
  }
}
