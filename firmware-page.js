// SPDX-License-Identifier: MIT
import {internetRelay} from './lab-config.js';
import {validateApp} from './lab-apps.js';
const $=id=>document.getElementById(id);
const absolute=path=>new URL(path,import.meta.url).href;
const size=bytes=>(bytes/1024**3).toFixed(2)+' ГиБ';
const records=new Map();
let catalog=[], dir, vm, port, releaseDisk, running=false, importing=false, uploading=false;
const decoder=new TextDecoder();
function say(id,text){$(id).textContent=text;}
function terminal(text){
  const view=$('serial'),bottom=view.scrollTop+view.clientHeight>=view.scrollHeight-12;
  const clean=text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replaceAll('\r','');
  view.textContent=(view.textContent+clean).slice(-70000);if(bottom)view.scrollTop=view.scrollHeight;
}
function controls(){
  const locked=running||importing;
  for(const id of ['volume','image-file','release','custom-kernel','custom-initrd','cmdline'])$(id).disabled=locked;
  $('subvolume').disabled=locked||!$('volume').value;$('power').disabled=locked;
  $('remove').disabled=locked||!$('volume').value;$('poweroff').disabled=!vm||uploading;
  $('serial-send').disabled=!vm;$('serial-input').disabled=!vm;
  $('guest-pick').disabled=!port||uploading;
}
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
    try{if(records.has(localStorage.getItem('flipper-firmware-disk')))$('volume').value=localStorage.getItem('flipper-firmware-disk');}catch{}
  }catch(e){say('disk-status',e.message);}
  controls();
}
function releaseUI(){
  const row=catalog.find(r=>r.build===Number($('release').value));if(!row)return;
  $('release-link').href=row.url;$('release-link').textContent='Скачать '+row.build+' · '+size(row.size);
}
$('release').onchange=releaseUI;
$('volume').onchange=()=>{try{localStorage.setItem('flipper-firmware-disk',$('volume').value);}catch{}controls();};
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
  const id=$('volume').value,r=records.get(id);if(!r||!confirm('Удалить диск «'+r.name+'» со всеми изменениями из этого браузера?'))return;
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
  if(/login:\s*$/.test(tail))say('status','Система ожидает входа');
}
async function boot(){
  if(running||importing)return;running=true;controls();$('serial').textContent='';say('status','Загрузка ядра ARM64…');
  try {
    const id=$('volume').value,disk=records.get(id);
    const customKernel=$('custom-kernel').files[0],customRam=$('custom-initrd').files[0];
    if(!!customKernel!==!!customRam)throw Error('Для собственного ядра выберите также совместимый initramfs.');
    if(disk?.build && disk.build<2505 && !customKernel)throw Error('Для сборки '+disk.build+' выберите её ядро и совместимый initramfs.');
    await lockDevice(id);
    const [{V86},kernel,initrd]=await Promise.all([
      import('./firmware/libv86.mjs'),bytes(customKernel,'./firmware/kernel-2507.gz',true),bytes(customRam,'./firmware/initramfs-2507.gz')
    ]);
    const args=$('cmdline').value.trim()||'console=tty0 console=hvc0 nokaslr panic=-1 rdinit=/init'+(disk?' systemd.wants=serial-getty@hvc0.service f1lab.root=auto f1lab.profile='+$('subvolume').value:'');
    vm=new V86({
      cpu_type:'arm64',machine_type:'virt',memory_size:(disk?1024:512)*1024**2,cpu_cores:1,
      cpu_worker:true,cpu_worker_url:absolute('./firmware/cpu-worker.js'),wasm_path:absolute('./firmware/v86-arm64.wasm'),
      kernel,initrd,cmdline:args,graphics_adapter:'none',virtio_rng:true,virtio_console:true,
      net_device:{type:'virtio',relay_url:internetRelay.replace(/^wss:/,'wisps:').replace(/^ws:/,'wisp:')},
      virtio_disks:disk?[{url:'opfs:flipper-firmware/'+id+'.img',disk_option:'read_write',id:'root'}]:[],
      disable_speaker:true,autostart:true
    });
    const current=vm;
    vm.add_listener('virtio-console0-output-bytes',reflectOutput);
    vm.add_listener('serial0-output-byte',b=>reflectOutput(String.fromCharCode(b)));
    vm.add_listener('emulator-error',e=>{terminal('\n'+String(e));say('status','Ошибка эмуляции · смотрите консоль');});
    say('status','Ядро запускается…');controls();
    import('./firmware/app-port.mjs').then(async({GuestAppPort})=>{
      const handle=new GuestAppPort(current);
      try{const hello=await handle.ready({timeout:420000});if(vm!==current){handle.close();return;}port=handle;port.guestMode=hello.mode;controls();say('guest-result',hello.mode==='diagnostic'?'Канал открыт · диагностический RAM-диск':'Канал с гостем открыт');}
      catch{handle.close();}
    }).catch(()=>{});
  }catch(e){if(vm)await vm.destroy().catch(()=>{});vm=null;running=false;releaseDisk?.();releaseDisk=null;say('status',e.message);controls();}
}
async function stop(){
  if(!vm||uploading)return;const guest=vm;vm=null;port?.close();port=null;controls();say('status','Остановка виртуальной машины…');
  try{await guest.stop();await guest.destroy();say('status','Виртуальная машина остановлена');}
  catch(e){say('status',e.message);}finally{running=false;releaseDisk?.();releaseDisk=null;controls();}
}
$('power').onclick=boot;$('poweroff').onclick=stop;
function sendKeys(text){if($('serial-port').value==='uart')vm?.serial0_send(text);else vm?.virtio_console_send(text);}
$('serial-form').onsubmit=e=>{e.preventDefault();if(!vm)return;sendKeys($('serial-input').value+'\n');$('serial-input').value='';};
$('serial').onkeydown=e=>{if(!vm||e.metaKey||e.altKey)return;const special={Enter:'\r',Backspace:'\x7f',Tab:'\t',ArrowUp:'\x1b[A',ArrowDown:'\x1b[B',ArrowRight:'\x1b[C',ArrowLeft:'\x1b[D',Escape:'\x1b'};const str=special[e.key]||(e.key.length===1?(e.ctrlKey?String.fromCharCode(e.key.toUpperCase().charCodeAt(0)&31):e.key):'');if(str){e.preventDefault();sendKeys(str);}};
async function install(file){
  if(!file||uploading)return;
  try{
    validateApp(file);if(!port)throw Error('Канал приложений откроется после запуска совместимого initramfs.');
    uploading=true;controls();$('guest-progress').hidden=false;$('guest-progress').value=0;
    say('guest-result','Копирование '+file.name);
    await port.install(file,{onProgress:(done,total)=>{$('guest-progress').value=done/total;}});
    if(port.guestMode==='diagnostic'){say('guest-result','Файл записан в /home/user/Apps диагностической оболочки. Для запуска FlipCTL загрузите диск Flipper OS.');return;}
    say('guest-result','Файл сохранён. Запуск в FlipCTL…');
    await port.open(file.name);say('guest-result','FlipCTL открыл '+file.name);
  }catch(e){say('guest-result',e.message);}finally{uploading=false;controls();$('guest-progress').hidden=true;$('guest-file').value='';}
}
$('guest-pick').onclick=()=>$('guest-file').click();$('guest-file').onchange=e=>install(e.target.files[0]);
for(const type of ['dragover','drop','dragleave'])$('firmware-app').addEventListener(type,e=>{e.preventDefault();$('firmware-app').classList.toggle('drag',type==='dragover');if(type==='drop')install(e.dataTransfer.files[0]);});
addEventListener('beforeunload',e=>{if(running||importing){e.preventDefault();e.returnValue='';}});
load();
