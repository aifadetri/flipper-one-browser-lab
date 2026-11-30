// SPDX-License-Identifier: MIT
import RFB from '@novnc/novnc';
let rfb, channel, frameTimer, nextChannel = 0;

class GuestChannel {
  constructor(worker) {
    this.worker = worker;
    this.id = ++nextChannel;
    this.protocol = 'binary';
    this.binaryType = 'arraybuffer';
    this.readyState = 'connecting';
    this.onopen = null;
    this.onmessage = null;
    this.onerror = null;
    this.onclose = null;
    worker.postMessage({type:'desktop-open', channelId:this.id});
  }
  send(data) {
    if (this.readyState !== 'open') return;
    const value = new Uint8Array(data).slice();
    this.worker.postMessage({type:'desktop-write', channelId:this.id, value}, [value.buffer]);
  }
  close() {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.worker.postMessage({type:'desktop-close', channelId:this.id});
    this.onclose?.({code:1000, reason:'Closed'});
  }
  receive(m) {
    if (m.channelId !== this.id || this.readyState === 'closed') return;
    if (m.type === 'desktop-open') { this.readyState = 'open'; this.onopen?.({}); }
    if (m.type === 'desktop-data') this.onmessage?.({data:m.value.buffer});
    if (m.type === 'desktop-closed') {
      this.readyState = 'closed';
      this.onclose?.({code:m.error ? 1011 : 1000, reason:m.error || 'Closed'});
    }
  }
}

export function connectDesktop(target, worker, onStatus) {
  return connectRawDesktop(target,()=>new GuestChannel(worker),onStatus);
}
export function connectRawDesktop(target, makeChannel, onStatus) {
  disconnectDesktop();
  channel = makeChannel();
  const current = new RFB(target, channel, {shared:true});
  rfb = current;
  current.scaleViewport = true;
  current.resizeSession = false;
  current.background = '#101216';
  current.addEventListener('connect', () => {
    if(rfb!==current)return;
    onStatus('Видеоканал подключён · загрузка рабочего стола…');
    const sample=document.createElement('canvas');sample.width=40;sample.height=24;
    const ctx=sample.getContext('2d',{willReadFrequently:true});
    const check=()=>{
      if(rfb!==current)return;
      const source=target.querySelector('canvas');
      if(source?.width && source.height){
        ctx.drawImage(source,0,0,sample.width,sample.height);
        const pixels=ctx.getImageData(0,0,sample.width,sample.height).data;
        let changed=0;
        for(let i=4;i<pixels.length;i+=4){
          if(Math.abs(pixels[i]-pixels[0])+Math.abs(pixels[i+1]-pixels[1])+Math.abs(pixels[i+2]-pixels[2])>24)changed++;
        }
        if(changed>10){onStatus('Подключён');return;}
      }
      frameTimer=setTimeout(check,1500);
    };
    check();
  });
  current.addEventListener('disconnect', e => {
    if(rfb===current){clearTimeout(frameTimer);onStatus(e.detail.reason || 'Соединение закрыто');}
  });
}
export function desktopMessage(m) { channel?.receive(m); }
export function disconnectDesktop() {
  clearTimeout(frameTimer);
  const old = rfb;
  rfb = null;
  old?.disconnect();
  channel?.close();
  channel = null;
}
