// SPDX-License-Identifier: MIT
const incoming='virtio-console3-output-bytes',outgoing='virtio-console3-input-bytes';
const OPEN=1,DATA=2,CLOSE=3,OPENED=4,ACK=5,MAX_CHUNK=2048;
// WebSocket-compatible raw channel for noVNC. Each host write waits for a guest
// acknowledgement before sending the next frame into the virtio RX queue.
export class StockDesktopChannel {
  constructor(vm, timeout=600000) {
    this.vm=vm;this.protocol='binary';this.binaryType='arraybuffer';this.readyState='connecting';
    this.onopen=null;this.onmessage=null;this.onerror=null;this.onclose=null;
    this.buffer=new Uint8Array();this.queue=[];this.ack=false;this.timer=null;
    this.deadline=Date.now()+timeout;
    this.receive=chunk=>{
      const bytes=new Uint8Array(this.buffer.length+chunk.length);
      bytes.set(this.buffer);bytes.set(chunk,this.buffer.length);let pos=0;
      while(bytes.length-pos>=8){
        if(bytes[pos]!==70||bytes[pos+1]!==49||bytes[pos+2]!==86||bytes[pos+3]!==78){pos++;continue;}
        const n=bytes[pos+6]|(bytes[pos+7]<<8);
        if(bytes.length-pos<n+8)break;
        const op=bytes[pos+4],body=bytes.slice(pos+8,pos+8+n);pos+=8+n;
        if(op===OPENED&&this.readyState==='connecting'){
          clearTimeout(this.timer);this.readyState='open';this.onopen?.({});
        }else if(op===CLOSE&&this.readyState==='open'){this.end(false);return;}
        else if(op===DATA&&this.readyState==='open'){this.onmessage?.({data:body.buffer});}
        else if(op===ACK){clearTimeout(this.timer);this.ack=false;this.flush();}
      }
      this.buffer=bytes.slice(pos);
    };
    vm.add_listener(incoming,this.receive);
    const open=()=>{
      if(this.readyState!=='connecting')return;
      if(Date.now()>this.deadline){this.end(false);return;}
      this.sendPacket(OPEN);this.timer=setTimeout(open,1500);
    };
    this.timer=setTimeout(open,0);
  }
  sendPacket(op,data=new Uint8Array()) {
    const packet=new Uint8Array(data.length+8);
    packet.set([70,49,86,78,op,0,data.length&255,data.length>>8]);packet.set(data,8);
    this.vm.bus.send(outgoing,packet);
  }
  send(raw) {
    if(this.readyState!=='open')return;
    const bytes=raw instanceof ArrayBuffer?new Uint8Array(raw):new Uint8Array(raw.buffer,raw.byteOffset,raw.byteLength);
    for(let p=0;p<bytes.length;p+=MAX_CHUNK)this.queue.push(bytes.slice(p,p+MAX_CHUNK));
    this.flush();
  }
  flush() {
    if(this.ack||!this.queue.length||this.readyState!=='open')return;
    this.ack=true;this.sendPacket(DATA,this.queue.shift());this.timer=setTimeout(()=>this.end(false),30000);
  }
  end(clean) {
    if(this.readyState==='closed')return;
    clearTimeout(this.timer);this.readyState='closed';this.queue=[];
    this.vm.remove_listener(incoming,this.receive);
    this.onclose?.({code:clean?1000:1011,reason:clean?'Closed':'Guest display disconnected'});
  }
  close(){if(this.readyState==='closed')return;this.sendPacket(CLOSE);this.end(true);}
}
