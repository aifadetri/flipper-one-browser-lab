// SPDX-License-Identifier: MIT
const keys=['up','down','left','right','ok','back','appsw','view','power','edit','run','esc','ptt'];
export class StockPanel {
  constructor(vm) {
    this.vm=vm;
    this.packets=new Uint8Array();
    this.requests=new Map();
    this.id=0;
    this.output=b=>{
      const bytes=new Uint8Array(this.packets.length+b.length);
      bytes.set(this.packets);bytes.set(b,this.packets.length);let i=0;
      while(bytes.length-i>=12){
        if(bytes[i]!==70||bytes[i+1]!==49||bytes[i+2]!==68||bytes[i+3]!==80){i++;continue;}
        const v=new DataView(bytes.buffer,i), len=v.getUint16(6,true);
        if(bytes.length-i<12+len)break;
        const id=v.getUint32(8,true), req=this.requests.get(id);
        if(req){
          clearTimeout(req.timer);this.requests.delete(id);
          if(bytes[i+5]===0)req.resolve(bytes.slice(i+12,i+12+len));
          else req.reject(Error(({3:'Guest monitor switch failed',5:'Guest sync failed',6:'Guest battery update failed',7:'Guest Ethernet switch failed'})[req.op]||'FlipCTL is not ready'));
        }
        i+=12+len;
      }
      this.packets=bytes.slice(i);
    };
    vm.add_listener('virtio-console2-output-bytes',this.output);
  }
  send(op,opt=0,value=0,timeout=5000){
    const h=new Uint8Array(12);
    h.set([70,49,68,80,op,opt,value]);const id=this.id=(this.id+1)>>>0;new DataView(h.buffer).setUint32(8,id,true);
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.requests.delete(id);reject(Error('Panel timeout'));},timeout);
      this.requests.set(id,{resolve,reject,timer,op});
      try{this.vm.bus.send('virtio-console2-input-bytes',h);}catch(e){clearTimeout(timer);this.requests.delete(id);reject(e);}
    });
  }
  async frame(timeout=5000){
    const bytes=await this.send(1,0,0,timeout);
    if(bytes.length<8)throw Error('Short panel frame');const v=new DataView(bytes.buffer,bytes.byteOffset);
    const x=v.getUint16(0,true),y=v.getUint16(2,true),w=v.getUint16(4,true),h=v.getUint16(6,true);
    if(!w||!h||x+w>256||y+h>144||bytes.length!==w*h+8)throw Error('Invalid panel frame');
    return {x,y,w,h,grey:bytes.subarray(8)};
  }
  async sync(){await this.send(5,0,0,60000);}
  async setPower(level,charging){
    if(!Number.isInteger(level)||level<0||level>100||typeof charging!=='boolean')throw Error('Invalid battery or charger state');
    await this.send(6,level,charging?1:0,45000);
    return {level,charging};
  }
  async setEthernet(connected){
    if(typeof connected!=='boolean')throw Error('Invalid Ethernet cable state');
    await this.send(7,connected?1:0,0,75000);
    return connected;
  }
  async setDisplay(name){const mode=['off','hdmi','usb-c'].indexOf(name);if(mode<0)throw Error('Unknown display');await this.send(3,mode,0,20000);return name;}
  async getDisplay(){return new TextDecoder().decode(await this.send(4)).trim();}
  key(name,down){const k=keys.indexOf(name);if(k===-1)return Promise.reject(Error('Unknown key'));return this.send(2,k,down?1:0);}
  close(){this.vm.remove_listener('virtio-console2-output-bytes',this.output);for(const r of this.requests.values()){clearTimeout(r.timer);r.reject(Error('Panel closed'));}this.requests.clear();}
}
