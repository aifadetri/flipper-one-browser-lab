// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Flipper One Lab contributors
import {createKernel, wispBackend, openDataDisk, bundledBoot} from './vendor/web.mjs';
import {backupDisk,restoreDisk,defaultDisk,validDisk} from './test-disks.js';
import {importApp} from './lab-apps.js';
let vm, dataDisk, saveTimer, saving, desktopSocket, desktopWriter, desktopId = 0, diskName;
let changes = Promise.resolve(), shuttingDown = false, initialDevices;
const asset = path => new URL(path, import.meta.url).href;
let profile='flipper';
import {internetRelay as WISP,diskAssets} from './lab-config.js';
const active = new Map();
const enc=new TextEncoder();
const send=(type,detail={})=>postMessage({type,...detail});
async function disk(){
 const prefix=new URL(profile==='kde'?'kde/':'./',diskAssets).href;
 const manifest=await (await fetch(prefix+'disk.json')).json();
 const cache=new Map();let loaded=0;
 const cacheReady=globalThis.caches?.open('flipper-one-images-v1').catch(()=>null);
 async function chunk(i){
  if(!cache.has(i))cache.set(i,(async()=>{
   const spec=manifest.chunks[i],url=prefix+spec.file+'?sha256='+spec.sha256;
   const cacheStore=await cacheReady;
   let res=await cacheStore?.match(url),cached=!!res;
   if(!res)res=await fetch(url);
   if(!res.ok)throw Error('Образ: HTTP '+res.status);
   let bytes=new Uint8Array(await res.arrayBuffer());
   const valid=async b=>b.length===spec.size && Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('')===spec.sha256;
   if(!await valid(bytes)){
    if(!cached)throw Error('Контрольная сумма образа не совпала');
    await cacheStore.delete(url);res=await fetch(url);if(!res.ok)throw Error('Образ: HTTP '+res.status);bytes=new Uint8Array(await res.arrayBuffer());
    if(!await valid(bytes))throw Error('Контрольная сумма образа не совпала');cached=false;
   }
   if(cacheStore&&!cached)void cacheStore.put(url,new Response(bytes)).catch(()=>{});
   loaded+=bytes.length;send('disk-progress',{loaded,total:manifest.size});return bytes;
  })());return cache.get(i);
 }
 return {size:manifest.size,readOnly:true,flags:1,blockSize:512,async read(off,views){
  for(const view of views){let written=0;while(written<view.length){const index=Math.floor(off/manifest.chunkSize),within=off%manifest.chunkSize;const b=await chunk(index);const n=Math.min(b.length-within,view.length-written);if(n<=0)throw Error('Чтение за границей образа');view.set(b.subarray(within,within+n),written);written+=n;off+=n;}}
 },write(){throw Error('Образ доступен только для чтения')}};
}
async function boot(){
 if(vm)return;
 send('phase',{text:'Проверка WebAssembly'});
 if(typeof WebAssembly.Suspending!=='function')throw Error('В браузере нет JSPI. Откройте страницу в актуальном Chrome или Edge.');
 send('phase',{text:'Загрузка ядра Linux'});
 const [distro,kernel]=await Promise.all([
  disk(),WebAssembly.compileStreaming(fetch(asset('./vendor/unkernel.wasm')))
 ]);
 send('phase',{text:'Открытие сохранённого диска'});
 try {
  dataDisk=await openDataDisk({name:diskName || defaultDisk(profile),version:'v1',backend:'opfs',template:bundledBoot(kernel).datadisk,waitMs:8000,log:text=>send('console',{text:text+'\n'})});
 }catch(e){throw Error('Не удалось открыть сохранения. Закройте другие вкладки эмулятора и используйте обычное окно браузера. '+e.message);}
 const net=wispBackend(WISP,{log:text=>{send('console',{text:text+'\n'});if(text.includes('wisp connected:'))send('network',{online:true,relay:WISP});if(text.includes('offline')||text.includes('closed'))send('network',{online:false,relay:WISP});}});
 vm=await createKernel({distro,kernel,disks:[dataDisk],net,memoryMiB:profile==='kde'?2048:768,jit:true,onDiskError:(_i,error)=>send('save-error',{error:String(error)}),onProgress:p=>send('kernel-progress',{progress:p})});
 // The SDK closes disks it owns when the guest stops.
 vm.own([dataDisk]);
 send('storage',{persistent:dataDisk.persistent,backend:'opfs'});
 vm.onOutput(b=>send('console',{text:new TextDecoder().decode(b)}));
 vm.exited.then(result=>{clearInterval(saveTimer);send('exited',{result});});
 send('phase',{text:'Запуск Linux · чтение образа'});
 // The first guest command can wait on the image downloads that bring Linux up.
 const runtimes=await vm.exec('/bin/sh',['-c',`
 if [ -x /usr/bin/sway ] && [ -f /var/lib/flipper-web/wayland-v2 ]; then echo sway; fi
 if [ -r /opt/flipper-web/mesa/lib/libEGL.so.1 ] && [ -f /var/lib/flipper-web/mesa-softpipe-v1 ]; then echo mesa; fi
 `],{timeout:180000});
 if(runtimes.exitCode!==0)throw Error('Не удалось проверить установленную среду приложений: '+runtimes.stderr);
 const installed=runtimes.stdout.split('\n');
 const apps=installed.includes('sway')?null:checkedRuntime('app-runtime-v1.tar.gz','45215ef23057180bec97de6ff8f2118a5e1d399262f2702ddfdbad744bf50a9b');
 const graphics=installed.includes('mesa')?null:checkedRuntime('mesa-runtime-v1.tar.gz','b16af20182bbabcb22ab3d089c21a72e856818ed08b82224b345e2be4516478d');
 apps?.catch(()=>{});graphics?.catch(()=>{});
 if(profile==='kde'){
  // The browser owns the session. A new lab disk has no unlock password.
  const config=await vm.exec('/bin/sh',['-ec',`
if [ ! -e /home/user/.config/kscreenlockerrc ]; then
 runuser -u user -- env HOME=/home/user kwriteconfig6 --file kscreenlockerrc --group Daemon --key Autolock false
 runuser -u user -- env HOME=/home/user kwriteconfig6 --file kscreenlockerrc --group Daemon --key LockOnResume false
fi`],{user:'root'});
  if(config.exitCode!==0)throw Error(config.stderr);
 }
 if(apps)await prepareApps(apps);
 if(graphics)await prepareGraphics(graphics);
 const startup=await vm.exec('/bin/sh',['-ec',`
alive() { ps -C flipctl -o stat= | grep -qv '^[[:space:]]*Z'; }
if [ "$1" = refresh ] && alive; then
 pkill -TERM -x flipctl || true
 for i in $(seq 1 40); do alive || break; sleep .1; done
 if alive; then pkill -KILL -x flipctl; fi
fi
if ! alive; then nohup /usr/local/bin/start-flipper-web >/tmp/flipctl.log 2>&1 </dev/null & fi
`,'startup',apps||graphics?'refresh':'resume'],{user:'root'});
 if(startup.exitCode!==0)throw Error(startup.stderr);
 const devices=await initializeDevices();
 send('phase',{text:'Запуск FlipCTL'});

 let ready=false;
 for(let i=0;i<100;i++){
  try{const res=await vm.fetch('http://localhost:8899/');if(res.ok){await res.text();ready=true;break;}await res.body?.cancel();}
  catch(e){if(i===99)throw e;}
  await new Promise(r=>setTimeout(r,300));
 }
 if(!ready)throw Error('FlipCTL не ответил. Откройте журнал загрузки.');
 send('ready',{profile,devices});
 await save();
 saveTimer=setInterval(()=>save().catch(e=>send('save-error',{error:e.message})),10000);
}
async function checkedRuntime(name,expected){
 const res=await fetch(asset('./assets/'+name));
 if(!res.ok)throw Error('Не загрузился компонент '+name+' · HTTP '+res.status);
 const compressed=await res.blob();
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await compressed.arrayBuffer())),b=>b.toString(16).padStart(2,'0')).join('');
 if(hash!==expected)throw Error('Контрольная сумма '+name+' не совпала');
 return new Uint8Array(await new Response(compressed.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
}
async function prepareApps(runtime){
 const version='wayland-v2';
 send('phase',{text:'Подготовка запуска приложений · около 25 МБ'});
 const bytes=await runtime;
 send('phase',{text:'Установка среды приложений'});
 const tarArgs=['-xf','-','-C','/'];
 // KDE already uses the shared X11 libraries during its first boot.
 // Extract only missing files so xkbcomp never observes an unlinked library.
 if(profile==='kde')tarArgs.unshift('--skip-old-files');
 const unpack=await vm.exec('/bin/tar',tarArgs,{user:'root',input:bytes});
 if(unpack.exitCode!==0)throw Error('Не удалось установить среду приложений: '+unpack.stderr);
 const result=await vm.exec('/bin/bash',['-lc',`set -eu
/usr/sbin/ldconfig
/usr/bin/sway --version
mkdir -p /var/lib/flipper-web
# Browser audio is not exposed yet; SDL apps must not probe missing ALSA hardware.
sed -i 's/-- env HOME=/-- env SDL_AUDIODRIVER=dummy HOME=/' /usr/local/bin/start-flipper-web
touch /var/lib/flipper-web/${version}
`],{user:'root'});
 if(result.exitCode!==0)throw Error('Среда приложений не запустилась: '+result.stderr);
 send('console',{text:'Среда приложений установлена: '+result.stdout+'\n'});
}
async function prepareGraphics(runtime){
 const marker='/var/lib/flipper-web/mesa-softpipe-v1';
 send('phase',{text:'Подготовка графики Doom · около 5 МБ'});
 const bytes=await runtime;
 const unpack=await vm.exec('/bin/tar',['-xf','-','-C','/'],{user:'root',input:bytes});
 if(unpack.exitCode!==0)throw Error('Не удалось установить графический драйвер: '+unpack.stderr);
 const result=await vm.exec('/bin/bash',['-lc',`set -eu
if ! grep -q SDL_VIDEO_EGL_DRIVER /usr/local/bin/start-flipper-web; then
 sed -i 's@ HOME=/home/user@ SDL_RENDER_DRIVER=software SDL_VIDEO_EGL_DRIVER=/opt/flipper-web/mesa/lib/libEGL.so.1 SDL_VIDEO_GL_DRIVER=/opt/flipper-web/mesa/lib/libGLESv2.so.2 LD_LIBRARY_PATH=/opt/flipper-web/mesa/lib HOME=/home/user@' /usr/local/bin/start-flipper-web
fi
touch ${marker}
`],{user:'root'});
 if(result.exitCode!==0)throw Error('Не удалось включить программную графику: '+result.stderr);
 send('console',{text:'Mesa Softpipe установлена. Графика SDL работает на процессоре.\n'});
}
async function save(){
 if(saving)return saving;
 saving=(async()=>{const ok=await vm.sync({timeout:15000});if(!ok)throw Error('Запись на диск не завершилась вовремя');send('saved',{at:Date.now()});return true;})().finally(()=>saving=null);
 return saving;
}
async function guestState(...args) {
 const r=await vm.exec('/usr/local/sbin/flipper-lab', args, {user:'root'});
 if(r.exitCode!==0)throw Error((r.stderr || r.stdout || 'Ошибка виртуального оборудования').trim());
 return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
async function initializeDevices(){
 send('phase',{text:'Подключение виртуальных устройств'});
 const files = {'flipper-lab':'/usr/local/sbin/flipper-lab','flipper-lab-http':'/usr/local/libexec/flipper-lab-http','nmcli':'/usr/local/bin/nmcli'};
 for(const [file,path] of Object.entries(files)){
  const response=await fetch(asset('./guest/'+file));
  if(!response.ok)throw Error('Не загрузился компонент стенда '+file);
  const install=await vm.exec('/bin/sh',['-ec','mkdir -p /usr/local/libexec; cat > "$1"; chmod 755 "$1"','install',path],{user:'root',input:new Uint8Array(await response.arrayBuffer())});
  if(install.exitCode!==0)throw Error(install.stderr);
 }
 const initial = initialDevices || {ethernet:true,wifi:'off',charging:false,battery:75,display:profile==='kde'?'hdmi':'off'};
 return guestState('set',...validateState(initial));
}
function validateState(s){
 if(!s || typeof s.ethernet!=='boolean' || typeof s.charging!=='boolean' ||
    !['off','eth1','usb'].includes(s.peer ?? 'off') || !['off','lab','guest'].includes(s.wifi) || !['off','hdmi','usb-c'].includes(s.display) ||
    (profile!=='kde' && s.display!=='off') || !Number.isInteger(s.battery) || s.battery<0 || s.battery>100)
   throw Error('Некорректное состояние оборудования');
 return [s.ethernet?'1':'0',s.wifi,s.charging?'1':'0',String(s.battery),s.display,s.peer || 'off'];
}
function endDesktop(){
 desktopSocket?.close(); desktopSocket=null; desktopWriter=null;
}
async function openDesktop(channelId){
 endDesktop();desktopId=channelId;
 try{
  const started=Date.now();
  let socket, recovered=false;
  while(desktopId===channelId && !shuttingDown && Date.now()-started<300000){
   const check=await vm.exec('/bin/sh',['-c',"ps -C plasmashell -o stat= | grep -qv '^[[:space:]]*Z'"]);
   if(check.exitCode===0){
    try{socket=await vm.connect(5900);break;}catch{}
   }else if(!recovered && Date.now()-started>75000){
    const res=await fetch(asset('./guest/flipper-kde-recover'));
    if(!res.ok)throw Error('Не загрузился компонент запуска KDE');
    const attempt=await vm.exec('/bin/bash',['-s'],{user:'root',input:new Uint8Array(await res.arrayBuffer())});
    if(attempt.exitCode!==0)send('console',{text:attempt.stderr});
    recovered=true;
   }
   await new Promise(resolve=>setTimeout(resolve,1500));
  }
  if(!socket){
   if(desktopId!==channelId || shuttingDown)return;
   const logs=await vm.exec('/bin/sh',['-c','tail -25 /tmp/kde.log; tail -12 /tmp/kde-vnc.log; tail -12 /tmp/kde-recover.log']);
   send('console',{text:logs.stdout+logs.stderr});
   throw Error('KDE не запустился. Журнал доступен в терминале. Подключите монитор повторно.');
  }
  if(desktopId!==channelId){socket.close();return;}
  desktopSocket=socket;desktopWriter=socket.writable.getWriter();
  send('desktop-open',{channelId});
  const reader=socket.readable.getReader();
  try {
   for(;;){
    const {value,done}=await reader.read();
    if(done || channelId!==desktopId)break;
    const copy=value.slice();postMessage({type:'desktop-data',channelId,value:copy},[copy.buffer]);
   }
  }finally{reader.releaseLock();}
  send('desktop-closed',{channelId});
 }catch(e){send('desktop-closed',{channelId,error:e.message});}
}
onmessage=async({data:m})=>{
 try{
  if(m.type==='backup-disk'||m.type==='restore-disk'){
   try{
    const p=m.profile==='kde'?'kde':'flipper';
    const value=m.type==='backup-disk'?await backupDisk(p,m.diskName):await restoreDisk(m.file,p);
    send('operation',{id:m.id,value});
   }catch(e){send('operation',{id:m.id,error:e.message});}return;
  }
  if(m.type==='boot'){profile=m.profile==='kde'?'kde':'flipper';diskName=validDisk(m.diskName,profile)?m.diskName:defaultDisk(profile);initialDevices=m.devices;await boot();return;}
  if(m.type==='desktop-open'){if(profile==='kde' && vm)await openDesktop(m.channelId);return;}
  if(m.type==='desktop-write'){if(m.channelId===desktopId)try{await desktopWriter?.write(m.value)}catch(e){send('desktop-closed',{channelId:m.channelId,error:e.message})}return;}
  if(m.type==='desktop-close'){if(m.channelId===desktopId){desktopId=0;endDesktop();}return;}
  if(['import','devices','device-status'].includes(m.type)){
   if(shuttingDown){send('operation',{id:m.id,error:'Linux выключается'});return;}
   changes=changes.then(async()=>{
   try{
    let value;
    if(m.type==='import'){
     value=await importApp(vm,m.file,(loaded,total)=>send('import-progress',{id:m.id,loaded,total}));
     await save();
    }else if(m.type==='devices'){
     await guestState('set',...validateState(m.state));value=await guestState('status');
    }else value=await guestState('status');
    send('operation',{id:m.id,value});
   }catch(e){send('operation',{id:m.id,error:e.message});}
   });
   await changes;return;
  }
  if(m.type==='save'){try{await save();send('operation',{id:m.id,ok:true})}catch(e){send('save-error',{error:e.message});send('operation',{id:m.id,error:e.message})}return;}
  if(m.type==='shutdown'){
   try{shuttingDown=true;clearInterval(saveTimer);await changes;endDesktop();await save();
    const exited=vm.exited;
    vm.exec('/usr/local/sbin/poweroff',[],{user:'root'}).catch(()=>{});
    let timer;await Promise.race([exited,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('Linux ещё завершает работу')),30000))]).finally(()=>clearTimeout(timer));
    await vm.stop();send('operation',{id:m.id,ok:true});
   }catch(e){shuttingDown=false;saveTimer=setInterval(()=>save().catch(e=>send('save-error',{error:e.message})),10000);send('operation',{id:m.id,error:e.message});}return;
  }
  if(m.type==='cancel'){active.get(m.id)?.abort();return;}
  if(m.type==='exec'){
   const result=await vm.exec('/bin/bash',['-lc',m.command]);send('exec-result',{id:m.id,result});return;
  }
  if(m.type==='http'){
   if(!vm)throw Error('Linux ещё не запущен');
   const ctl=new AbortController();active.set(m.id,ctl);
   try{
    const res=await vm.fetch('http://localhost:8899'+m.path,{...m.init,signal:ctl.signal});
    const appAction=m.init?.method==='POST' && ['/apps/run','/apps/install','/apps/remove'].includes(m.path);
    let actionReply='';
    send('http-head',{id:m.id,status:res.status,headers:[...res.headers]});
    if(res.body){const reader=res.body.getReader();for(;;){const {value,done}=await reader.read();if(done)break;if(appAction)actionReply+=new TextDecoder().decode(value);const copy=value.slice();postMessage({type:'http-data',id:m.id,value:copy},[copy.buffer]);}}
    send('http-end',{id:m.id});
    let actionOK=false;try{actionOK=appAction && res.ok && JSON.parse(actionReply).ok===true}catch{}
    if(actionOK && m.path==='/apps/run')send('app-started');
    if(actionOK && ['/apps/install','/apps/remove'].includes(m.path))await save();
   }catch(e){send('http-error',{id:m.id,error:e.message})}finally{active.delete(m.id)}
  }
 }catch(e){if(!vm)dataDisk?.close();send('error',{error:e.stack||e.message})}
};
