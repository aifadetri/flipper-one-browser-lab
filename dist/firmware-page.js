// SPDX-License-Identifier: MIT
import {connectRawDesktop,disconnectDesktop} from './desktop.js';
import {internetRelay} from './lab-config.js';
import {validateApp,helloExample} from './lab-apps.js';
const $=id=>document.getElementById(id);
const absolute=path=>new URL(path,import.meta.url).href;
const size=bytes=>(bytes/1024**3).toFixed(2)+' ГиБ';
const localDiskUrl=absolute('./local-flipper-2507.img');
const localDiskId='local-2507';
const records=new Map();
let stockPanel, pendingAppPort, desktopType, queuedApp, activeDisplay='off';
let catalog=[], dir, vm, port, releaseDisk, running=false, importing=false, uploading=false;
let hardwareBusy=false, hardware;
let panelHasFrame=false, launching;
const decoder=new TextDecoder();
function say(id,text){$(id).textContent=text;}
function terminal(text){
  const view=$('serial'),bottom=view.scrollTop+view.clientHeight>=view.scrollHeight-12;
  const clean=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replaceAll('\r','');
  view.textContent=(view.textContent+clean).slice(-70000);if(bottom)view.scrollTop=view.scrollHeight;
}
function controls(){
  const locked=running||importing;
  for(const id of ['volume','image-file','release','custom-kernel','custom-initrd','cmdline','clock-mode'])$(id).disabled=locked;
  $('subvolume').disabled=$('boot-mode').disabled=locked||!$('volume').value;$('power').disabled=locked;
  $('remove').disabled=locked||!$('volume').value||$('volume').value===localDiskId;$('poweroff').disabled=!vm||(uploading&&!launching)||hardwareBusy;
  $('serial-send').disabled=!vm;$('serial-input').disabled=!vm;
  $('guest-pick').disabled=uploading||importing||Boolean(queuedApp)||(!port&&!$('volume').value)||$('custom-kernel').files.length>0;
  $('guest-example').disabled=$('guest-pick').disabled||!$('volume').value;
  const hardwareSupported=Boolean($('volume').value) && $('boot-mode').value==='quick' && !$('custom-kernel').files.length;
  $('stock-hardware').hidden=!hardwareSupported;
  $('stock-hardware').disabled=!hardwareSupported||!vm||!stockPanel||port?.guestMode!=='firmware'||hardwareBusy;
}
function renderHardware(){
  $('stock-ethernet').checked=hardware.ethernet;
  $('stock-charging').checked=hardware.charging;
  $('stock-battery').value=hardware.battery;
  say('stock-level',hardware.battery+'%');
}
async function changeHardware(kind){
  if($('stock-hardware').disabled)return;
  hardwareBusy=true;controls();say('stock-hardware-result','Применение…');
  try{
    if(kind==='ethernet'){
      const connected=$('stock-ethernet').checked;
      await stockPanel.setEthernet(connected);hardware.ethernet=connected;
    }else{
      const charging=$('stock-charging').checked,battery=Number($('stock-battery').value);
      await stockPanel.setPower(battery,charging);Object.assign(hardware,{battery,charging});
    }
    say('stock-hardware-result','');
  }catch(e){say('stock-hardware-result',e.message);}
  finally{renderHardware();hardwareBusy=false;controls();}
}
$('stock-battery').oninput=()=>say('stock-level',$('stock-battery').value+'%');
for(const name of ['ethernet','charging','battery'])$('stock-'+name).onchange=()=>changeHardware(name);
$('boot-mode').onchange=$('custom-kernel').onchange=controls;
function addDisk(r){
  if(!/^[a-f0-9-]{36}$/.test(r.id)||!Number.isSafeInteger(r.size)||!r.name)return;
  records.set(r.id,r);$('volume').add(new Option((r.build?'Flipper OS '+r.build:r.name)+' · '+size(r.size),r.id));
}
async function load(){
  try{
    const response=await fetch(absolute('./firmware/catalog.json'));
    if(!response.ok)throw Error('Каталог недоступен');
    catalog=(await response.json()).builds;
    for(const r of catalog)$('release').add(new Option('Flipper OS '+r.build+' · '+r.built.slice(0,10),String(r.build)));
    releaseUI();
    dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('flipper-firmware',{create:true});
    for await(const [name,h] of dir.entries()){
      if(!/^[a-f0-9-]{36}\.entry\.json$/.test(name))continue;
      try{const entry=JSON.parse(await (await h.getFile()).text());await dir.getFileHandle(entry.id+'.img');addDisk(entry);}catch{}
    }
  }catch(e){say('disk-status',e.message);}
  if(location.hostname==='127.0.0.1'){
    const available=await fetch(localDiskUrl,{method:'HEAD',signal:AbortSignal.timeout(2000)}).catch(()=>null);
    const diskSize=Number(available?.headers.get('Content-Length'));
    if(available?.ok && diskSize===6374293504 && available.headers.get('Accept-Ranges')==='bytes'){
      records.set(localDiskId,{build:2507,size:diskSize});
      $('volume').add(new Option('Flipper OS 2507 · напрямую с Mac, без сохранения',localDiskId));
    }
  }
  try{
    const saved=localStorage.getItem('flipper-firmware-disk');
    if(records.has(saved))$('volume').value=saved;
  }catch{}
  if(records.has(localDiskId) && new URLSearchParams(location.search).get('disk')===localDiskId)$('volume').value=localDiskId;
  if($('volume').value===localDiskId)say('disk-status','Диск читается напрямую с Mac. Изменения сбрасываются при остановке ВМ.');
  controls();
}
function releaseUI(){
  const row=catalog.find(r=>r.build===Number($('release').value));if(!row)return;
  $('release-link').href=row.url;$('release-link').textContent='Скачать '+row.build+' · '+size(row.size);
}
$('release').onchange=releaseUI;
$('volume').onchange=()=>{
  const id=$('volume').value;
  try{localStorage.setItem('flipper-firmware-disk',id);}catch{}
  say('disk-status',id===localDiskId?'Диск читается напрямую с Mac. Изменения сбрасываются при остановке ВМ.':'');
  controls();
};
async function importDisk(file){
  if(!file||running||importing)return;
  if(file.size<4){say('disk-status','Файл слишком мал для образа диска.');return;}
  importing=true;controls();navigator.storage.persist?.().catch(()=>{});
  const bar=$('disk-progress');bar.hidden=false;bar.value=0;
  try{
    await navigator.locks.request('flipper-firmware-import',async()=>{
      // A closed tab can leave an uncommitted import. Only the import lock owner reclaims it.
      for await(const [n] of dir.entries()){
        if(!/^[a-f0-9-]{36}\.img$/.test(n))continue;
        try{await dir.getFileHandle(n.slice(0,-4)+'.entry.json');}catch(e){if(e.name==='NotFoundError')await dir.removeEntry(n);}
      }
      const w=new Worker(absolute('./firmware-import.js'),{type:'module'});
      try{
        const r=await new Promise((resolve,reject)=>{
          w.onerror=e=>reject(Error(e.message));
          w.onmessage=({data:m})=>{
            if(m.type==='progress'){bar.value=m.read/m.total;say('disk-status','Импорт '+Math.round(100*bar.value)+'% · записано '+size(m.output));}
            if(m.type==='error')reject(Error(m.error));
            if(m.type==='complete')resolve(m.record);
          };w.postMessage({file,catalog});
        });
        addDisk(r);$('volume').value=r.id;$('volume').onchange();
        say('disk-status',(r.build?'Сборка '+r.build+' · SHA-256 совпал':'Локальный образ')+' · '+size(r.size));
      }finally{w.terminate();}
    });
  }catch(e){say('disk-status',e.message);}
  finally{importing=false;bar.hidden=true;$('image-file').value='';controls();}
}
$('image-file').onchange=e=>importDisk(e.target.files[0]);
$('remove').onclick=async()=>{
  const id=$('volume').value,r=records.get(id);if(!r||id===localDiskId||!confirm('Удалить диск «'+r.name+'» со всеми изменениями из этого браузера?'))return;
  try{await navigator.locks.request('flipper-firmware-'+id,{ifAvailable:true},async lock=>{
    if(!lock)throw Error('Диск открыт в другой вкладке');
    await dir.removeEntry(id+'.img');await dir.removeEntry(id+'.entry.json');await dir.removeEntry(id+'.json').catch(()=>{});
    for await(const [n] of dir.entries()){if(n.startsWith(id+'.img.'))await dir.removeEntry(n);}
    records.delete(id);$('volume').selectedOptions[0].remove();$('volume').value='';$('volume').onchange();say('disk-status','Диск удалён');
  });}catch(e){say('disk-status',e.message);}
};
async function lockDevice(id){
  if(!id)return;
  await new Promise((resolve,reject)=>{
    navigator.locks.request('flipper-firmware-'+id,{ifAvailable:true},async lock=>{
      if(!lock){reject(Error('Диск уже открыт в другой вкладке'));return;}
      return new Promise(done=>{releaseDisk=done;resolve();});
    }).catch(reject);
  });
}
async function bytes(file,url,gzip=false){
  let buffer;
  if(file){if(file.size>256*1024**2)throw Error('Загрузочный файл больше 256 МиБ');buffer=await file.arrayBuffer();}
  else{const res=await fetch(absolute(url));if(!res.ok)throw Error('Не удалось загрузить '+url);buffer=await res.arrayBuffer();}
  const header=new Uint8Array(buffer,0,Math.min(2,buffer.byteLength));
  if(gzip && header[0]===31 && header[1]===139)buffer=await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
  return {buffer};
}
function reflectOutput(data){
  const text=typeof data==='string'?data:decoder.decode(data,{stream:true});terminal(text);
  const tail=$('serial').textContent.slice(-1600);
  if(tail.includes('ARM64 diagnostic shell ready'))say('status','Диагностическая оболочка Linux');
  if(tail.includes('Booting /sbin/init'))say('status','Загрузка системы с диска');
  if(tail.includes('quick-panel session started'))say('status','Профиль приложений запущен');
  if(/login:\s*$/.test(tail))say('status','Система ожидает входа');
}
async function boot(){
  if(running||importing)return;running=true;controls();$('serial').textContent='';say('status','Загрузка ядра ARM64…');
  panelHasFrame=false;hardware={ethernet:true,charging:false,battery:75};renderHardware();say('stock-hardware-result','');
  try {
    const id=$('volume').value,disk=records.get(id);
    const direct=id===localDiskId;
    const customKernel=$('custom-kernel').files[0],customRam=$('custom-initrd').files[0];
    if(!!customKernel!==!!customRam)throw Error('Для собственного ядра выберите также совместимый initramfs.');
    if(disk?.build && disk.build<2505 && !customKernel)throw Error('Для сборки '+disk.build+' выберите её ядро и совместимый initramfs.');
    if(!direct)await lockDevice(id);
    const [{V86},kernel,initrd]=await Promise.all([
      import('./firmware/libv86.mjs'),bytes(customKernel,'./firmware/kernel-2507.gz',true),bytes(customRam,'./firmware/initramfs-2507.gz')
    ]);
    const args=$('cmdline').value.trim()||'console=tty0 console=hvc0 nokaslr transparent_hugepage=never panic=-1 rdinit=/init f1lab.epoch='+Math.floor(Date.now()/1000)+(disk?' fstab=no systemd.wants=serial-getty@hvc0.service f1lab.root=auto f1lab.profile='+$('subvolume').value+($('boot-mode').value==='quick'?' f1lab.quick=1':''):'');
    const slowClock=!customKernel && $('clock-mode').value==='auto' && args.split(/\s+/).includes('f1lab.quick=1');
    vm=new V86({
      cpu_type:'arm64',machine_type:'virt',memory_size:(disk?1024:512)*1024**2,cpu_cores:1,
      ...(slowClock?{cpu_clock:{mode:'normal',rate:0.25}}:{}),
      cpu_worker:true,cpu_worker_url:absolute('./firmware/cpu-worker.js'),wasm_path:absolute('./firmware/v86-arm64.wasm'),
      kernel,initrd,cmdline:args,graphics_adapter:'none',virtio_rng:true,virtio_console:true,
      net_device:{type:'virtio',relay_url:internetRelay.replace(/^wss:/,'wisps:').replace(/^ws:/,'wisp:')},
      virtio_disks:direct?[{url:localDiskUrl,size:disk.size,async:true,disk_option:'read_only',id:'root'}]
        :disk?[{url:'opfs:flipper-firmware/'+id+'.img',disk_option:'read_write',id:'root'}]:[],
      disable_speaker:true,autostart:true
    });
    const current=vm;
    vm.add_listener('virtio-console0-output-bytes',reflectOutput);
    vm.add_listener('serial0-output-byte',b=>reflectOutput(String.fromCharCode(b)));
    vm.add_listener('emulator-error',e=>{terminal('\n'+String(e));say('status','Ошибка эмуляции · смотрите консоль');});
    say('status','Ядро запускается…');controls();
    if(disk && !customKernel){
      const {StockPanel}=await import('./firmware/stock-panel.mjs');
      if(vm!==current)return;
      stockPanel=new StockPanel(current);$('stock-screen').hidden=false;$('stock-panel').src='device-panel.html';
      if($('subvolume').value==='Desktop'){
        desktopType=(await import('./firmware/stock-desktop.mjs')).StockDesktopChannel;
        if(vm!==current)return;
        $('stock-monitor').hidden=false;$('firmware-screens').classList.add('dual');
        $('stock-port').value='hdmi';showDesktop('hdmi',false);
      }

    }
    if(!customKernel){
      const {GuestAppPort}=await import('./firmware/app-port.mjs');
      if(vm!==current)return;
      const handle=new GuestAppPort(current);pendingAppPort=handle;
      (async()=>{
        while(vm===current){
          try {
            const hello=await handle.ready({timeout:2500});
            if(vm!==current)break;
            port=handle;port.guestMode=hello.mode;controls();
            say('guest-result',hello.mode==='diagnostic'?'Канал открыт · диагностический RAM-диск':'Канал с гостем открыт');
            if(queuedApp){const file=queuedApp;queuedApp=null;void install(file);}
            return;
          }catch(e){if(e.code!=='TIMEOUT'){if(vm===current)say('guest-result',e.message);break;}}
          await new Promise(r=>setTimeout(r,2000));
        }
      })();
    }
  }catch(e){if(vm)await vm.destroy().catch(()=>{});vm=null;running=false;releaseDisk?.();releaseDisk=null;say('status',e.message);if(queuedApp){queuedApp=null;say('guest-result',e.message);}controls();}
}
async function stop(){
  if(!vm||(uploading&&!launching)||hardwareBusy)return;
  const guest=vm, panel=stockPanel, shouldSync=Boolean(port && panel);
  if(launching){
    launching.abort();launching=null;uploading=false;$('guest-progress').hidden=true;$('guest-file').value='';
    say('guest-result','Файл сохранён. Запуск отменён при остановке ВМ.');
  }
  if(queuedApp){queuedApp=null;say('guest-result','Очередь запуска отменена при остановке');}
  vm=null;controls();say('status',shouldSync?'Синхронизация гостевого диска…':'Остановка виртуальной машины…');
  let syncError='';
  try{
    if(shouldSync)try{await panel.sync();}catch(e){syncError=e.message;}
    pendingAppPort?.close();pendingAppPort=null;port=null;panel?.close();stockPanel=null;
    disconnectDesktop();activeDisplay='off';desktopType=null;
    $('stock-monitor').hidden=true;$('firmware-screens').classList.remove('dual');
    $('stock-panel').removeAttribute('src');$('stock-screen').hidden=true;
    await guest.stop();await guest.destroy();
    say('status',syncError?'ВМ остановлена. Синхронизация Linux: '+syncError:'Виртуальная машина остановлена');
  }catch(e){say('status',e.message);}
  finally{running=false;releaseDisk?.();releaseDisk=null;controls();}
}
$('power').onclick=boot;$('poweroff').onclick=stop;
function sendKeys(text){if($('serial-port').value==='uart')vm?.serial0_send(text);else vm?.virtio_console_send(text);}
$('serial-form').onsubmit=e=>{e.preventDefault();if(!vm)return;sendKeys($('serial-input').value+'\n');$('serial-input').value='';};
$('serial').onkeydown=e=>{if(!vm||e.metaKey||e.altKey)return;const special={Enter:'\r',Backspace:'\x7f',Tab:'\t',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D',Escape:'\x1b'};const str=special[e.key]||(e.key.length===1?(e.ctrlKey?String.fromCharCode(e.key.toUpperCase().charCodeAt(0)&31):e.key):'');if(str){e.preventDefault();sendKeys(str);}};
async function showDesktop(next, notify=true){
  const current=vm;
  if(!current||!desktopType)return;
  $('stock-port').disabled=true;
  try{
    if(notify && typeof stockPanel?.setDisplay==='function')await stockPanel.setDisplay(next);
    if(vm!==current)return;
    if(next==='off'){
      disconnectDesktop();$('stock-desktop').hidden=true;say('stock-monitor-status','Кабель отключён');
    }else{
      $('stock-desktop').hidden=false;
      if(activeDisplay==='off'){
        say('stock-monitor-status','Ожидание KDE…');
        connectRawDesktop($('stock-desktop'),()=>new desktopType(current,600000),s=>say('stock-monitor-status',s));
      }
    }
    activeDisplay=next;
  }catch(e){$('stock-port').value=activeDisplay;say('stock-monitor-status',e.message);}
  finally{$('stock-port').disabled=false;}
}
$('stock-port').onchange=()=>showDesktop($('stock-port').value);
window.flipperFrame=()=>{};
window.flipperDrop=files=>{if(files.length===1)receiveFile(files[0]);};
window.flipperHardwareKey=(key,down)=>stockPanel?.key(key,down).catch(e=>say('stock-status',e.message));
window.flipperHardwareStream=async(draw,status)=>{
  const panel=stockPanel;
  while(panel && panel===stockPanel){
    try{
      const {x,y,w,h,grey}=await panel.frame(12000);
      if(panel!==stockPanel)return;
      draw(grey,x,y,w,h);panelHasFrame=true;status('connected',true);say('stock-status','Подключён');
      await new Promise(r=>setTimeout(r,125));
    }catch(e){
      if(panel!==stockPanel)return;
      status('connecting',false);say('stock-status','Ожидание FlipCTL…');
      await new Promise(r=>setTimeout(r,1500));
    }
  }
};
async function receiveFile(file){
  if(!file||uploading||queuedApp)return;
  try{
    validateApp(file);
    if(file.size>64*1024**2)throw Error('Канал прошивки принимает приложения до 64 МиБ.');
    if(port){await install(file);return;}
    if($('custom-kernel').files.length)throw Error('Для импорта приложений выберите комплект Browser Lab с гостевым каналом.');
    if(!$('volume').value)throw Error('Для запуска FlipCTL добавьте диск с Flipper OS.');
    queuedApp=file;say('guest-result',file.name+' · ожидает запуска гостевой системы');controls();
    if(!running)await boot();
  }catch(e){queuedApp=null;say('guest-result',e.message);controls();}
}
async function install(file){
  if(!file||uploading)return;
  const target=port;
  let launch;
  try{
    validateApp(file);if(file.size>64*1024**2)throw Error('Канал прошивки принимает приложения до 64 МиБ.');if(!port)throw Error('Канал приложений откроется после запуска совместимого initramfs.');
    uploading=true;controls();$('guest-progress').hidden=false;$('guest-progress').value=0;
    say('guest-result','Копирование '+file.name);
    await target.install(file,{onProgress:(done,total)=>{$('guest-progress').value=done/total;}});
    if(target.guestMode==='diagnostic'){say('guest-result','Файл записан в /home/user/Apps диагностической оболочки. Для запуска FlipCTL загрузите диск Flipper OS.');return;}
    launch=launching=new AbortController();controls();$('guest-progress').hidden=true;
    if(stockPanel&&!panelHasFrame){
      say('guest-result','Файл сохранён. Ожидание встроенного экрана…');
      const deadline=Date.now()+240000;
      while(!panelHasFrame&&!launch.signal.aborted&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,500));
    }
    if(launch.signal.aborted)return;
    say('guest-result','Файл сохранён. Запуск в FlipCTL…');
    try{
      await target.openWhenReady(file.name,{signal:launch.signal});
      if(!launch.signal.aborted)say('guest-result','FlipCTL принял запрос запуска · '+file.name);
    }catch(e){if(!launch.signal.aborted)say('guest-result','Сохранено в /home/user/Apps. '+e.message);}
  }catch(e){say('guest-result',e.message);}
  finally{
    if(!launch||launching===launch){
      launching=null;uploading=false;controls();$('guest-progress').hidden=true;$('guest-file').value='';
    }
  }
}
$('guest-pick').onclick=()=>$('guest-file').click();$('guest-file').onchange=e=>receiveFile(e.target.files[0]);
$('guest-example').onclick=async()=>{
  let file;
  uploading=true;controls();say('guest-result','Загрузка Hello World…');
  try{file=await helloExample();}catch(e){say('guest-result',e.message);}
  finally{uploading=false;controls();}
  if(file)await receiveFile(file);
};
for(const type of ['dragover','drop','dragleave'])$('firmware-app').addEventListener(type,e=>{e.preventDefault();$('firmware-app').classList.toggle('drag',type==='dragover');if(type==='drop')receiveFile(e.dataTransfer.files[0]);});
addEventListener('beforeunload',e=>{if(running||importing){e.preventDefault();e.returnValue='';}});
load();
