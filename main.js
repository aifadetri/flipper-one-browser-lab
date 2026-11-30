// SPDX-License-Identifier: MIT
import {connectDesktop, disconnectDesktop, desktopMessage} from './desktop.js';
import {validateApp,helloExample} from './lab-apps.js';
const $ = id => document.getElementById(id);
const supported = typeof WebAssembly.Suspending === 'function';
const requests = new Map(), operations = new Map();
let worker, seq = 0, state = 'off', profile = 'kde', bootPromise, equipment, polling;
let zoom=false;
let busy = false, frames = 0, monitor = 'off', currentPage = '', queuedFile;
try {const stored = localStorage.getItem('flipper-one-profile'); if (['flipper','kde'].includes(stored)) profile = stored;} catch {}
function log(text) {
  const pre = $('log');
  pre.textContent = (pre.textContent + text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'')).slice(-110000);
  pre.scrollTop = pre.scrollHeight;
}
function phase(text) { $('status').textContent = text; $('boot-detail').textContent = text; }
function controls() {
  const ready = state === 'ready', locked = busy || state === 'boot' || state === 'stopping';
  $('start').disabled = !supported || locked;
  $('start').textContent = state === 'boot' ? 'Загружается…' : ready ? 'Перезапустить' : 'Включить';
  for (const id of ['apps','home','save','stop']) $(id).disabled = !ready || locked;
  for (const id of ['profile-flipper','profile-kde']) $(id).disabled = locked;
  $('lab-controls').disabled = !ready || locked;
  $('display').disabled = profile !== 'kde';
  $('detach').disabled = locked || !ready;
  $('try-app').disabled = $('pick-app').disabled = !supported || locked || Boolean(queuedFile);
  $('zoom').disabled=$('panel-png').disabled=!ready || currentPage!=='/';
  $('desktop-png').disabled=!ready || monitor==='off';
  for(const n of ['test-disk','backup','restore'])$(n).disabled=locked || !supported;
}
function profileUI() {
  document.body.dataset.profile = profile;
  for (const p of ['flipper','kde']) $('profile-'+p).setAttribute('aria-pressed',String(p === profile));
  $('profile-description').textContent = profile === 'kde' ? 'Встроенный экран и рабочий стол KDE в одной системе.' : 'Встроенный экран Flipper и менеджер приложений.';
  loadDisks();
  $('kernel').textContent = profile === 'kde' ? '2 ГБ памяти' : '768 МБ памяти';
}
function result(id, message, error = false) { $(id).textContent = message; $(id).dataset.error = String(error); }
function call(type, data = {}, timeout = 60000) {
  const id = ++seq;
  return new Promise((resolve,reject) => {
    const timer = setTimeout(() => {operations.delete(id);reject(Error('Linux не ответил вовремя. Подробности в терминале.'));}, timeout);
    operations.set(id,{resolve,reject,timer});
    worker.postMessage({type,id,...data});
  });
}
function dropRequests(reason) {
  for (const [id, r] of requests) {
    worker?.postMessage({type:'cancel',id}); r.cleanup?.();
    const err = new DOMException(reason,'AbortError');
    try { if (r.controller) r.controller.error(err); else r.reject(err); } catch {}
  }
  requests.clear();
}
function dispose() {
  clearInterval(polling);
  disconnectDesktop();
  dropRequests('Сеанс закрыт');
  for (const op of operations.values()) {clearTimeout(op.timer);op.reject(Error('Сеанс закрыт'));}
  operations.clear();
  worker?.terminate(); worker = null;
  currentPage = ''; $('device').removeAttribute('src'); $('device').hidden = true;
  monitor = 'off'; $('monitor').hidden = true; $('screens').classList.remove('dual');
  $('boot').hidden = false; $('status').dataset.live = 'false'; delete document.body.dataset.frames;
}
window.flipperFetch = (input, init = {}) => {
  if (!worker || state !== 'ready') return Promise.reject(Error('Linux выключен'));
  const url = new URL(typeof input === 'string' ? input : input.url, 'http://flipper/');
  if (!['/input','/stream','/apps.json','/apps/install','/apps/remove','/apps/run','/apps/icon'].includes(url.pathname))
    return Promise.reject(Error('Неизвестный адрес FlipCTL'));
  const sender = worker, id = ++seq;
  return new Promise((resolve,reject) => {
    const r = {resolve,reject}; requests.set(id,r);
    const cancel = () => {
      sender.postMessage({type:'cancel',id}); requests.delete(id); r.cleanup?.();
      const e = new DOMException('Aborted','AbortError'); if (r.controller) r.controller.error(e); else reject(e);
    };
    r.cleanup = () => init.signal?.removeEventListener('abort',cancel);
    if (init.signal?.aborted) {cancel();return;}
    init.signal?.addEventListener('abort',cancel,{once:true});
    sender.postMessage({type:'http',id,path:url.pathname+url.search,init:{method:init.method || 'GET',headers:init.headers,body:init.body}});
  });
};
function httpMessage(m) {
  const r = requests.get(m.id); if (!r) return;
  if (m.type === 'http-head') {
    const body = [204,205,304].includes(m.status) ? null : new ReadableStream({
      start(c){r.controller=c;},cancel(){requests.delete(m.id);r.cleanup();worker?.postMessage({type:'cancel',id:m.id});}
    });
    r.resolve(new Response(body,{status:m.status,headers:m.headers}));
  }
  if (m.type === 'http-data') r.controller?.enqueue(m.value);
  if (m.type === 'http-end') {r.controller?.close();r.cleanup();requests.delete(m.id);}
  if (m.type === 'http-error') {
    const error=Error(m.error); if(r.controller)r.controller.error(error);else r.reject(error);
    r.cleanup();requests.delete(m.id);
  }
}
window.flipperFrame = () => {
  frames++; if (frames === 1 || frames % 10 === 0) {
    $('frames').textContent = '256 × 144 · '+frames+' кадров'; document.body.dataset.frames = String(frames);
  }
};
window.flipperNavigate = (path, focus = true) => {
  if (state !== 'ready' || !['/','/apps'].includes(path)) return;
  if (currentPage !== path) {
    dropRequests('Смена экрана'); currentPage = path;
    const frame = $('device');
    frame.onload = () => {frame.contentDocument?.body.classList.toggle('zoom',zoom);if (focus) frame.contentWindow.focus();controls();};
    frame.src = path === '/apps' ? 'apps-panel.html' : 'device-panel.html';
    frame.hidden = false; $('boot').hidden = true;controls();
  } else if (focus) $('device').contentWindow.focus();
};
function setEquipment(s) {
  equipment = s;
  try{localStorage.setItem('flipper-one-devices-'+profile,JSON.stringify(s));}catch{}
  for (const k of ['display','wifi','battery','peer']) $(k).value = s[k];
  for (const k of ['ethernet','charging']) $(k).checked = s[k];
  $('level').textContent = s.battery+'%';
  $('desktop-png').disabled=state!=='ready'||s.display==='off';
  if (s.display === monitor) return;
  const hadScreen = monitor !== 'off'; monitor = s.display;
  const show = monitor !== 'off' && profile === 'kde';
  $('monitor').hidden = !show; $('screens').classList.toggle('dual',show);
  $('monitor-port').textContent = monitor === 'usb-c' ? 'USB-C 1 · DisplayPort' : 'HDMI';
  if (!show) {disconnectDesktop();return;}
  if (!hadScreen) {
    $('monitor-status').textContent = 'Запуск KDE Plasma…';
    connectDesktop($('desktop'),worker,text => {$('monitor-status').textContent = text;});
  }
}
async function adjust(values) {
  if (state !== 'ready' || busy) return;
  busy = true; controls(); result('hardware-status','Применение…');
  try {
    const next = await call('devices',{state:{...equipment,...values}});
    setEquipment(next); result('hardware-status','');
  } catch (e) {setEquipment(equipment);result('hardware-status',e.message,true);}
  finally {busy=false;controls();}
}
function backgroundStatus() {
  if (state !== 'ready' || busy || document.hidden || operations.size) return;
  call('device-status',{},15000).then(s=>{if (!busy && state === 'ready') setEquipment(s);}).catch(()=>{});
}
async function stop() {
  if (state !== 'ready' || busy) return;
  state = 'stopping'; controls(); phase('Сохранение и выключение…'); clearInterval(polling);
  try {
    await call('shutdown',{},90000);
    state = 'off'; dispose(); phase('Linux выключен. Сохранения записаны.');
  } catch (e) {
    state = 'ready'; polling=setInterval(backgroundStatus,15000); phase(e.message);throw e;
  } finally {controls();}
}
function start() {
  if (state === 'boot') return bootPromise;
  if (state === 'ready') return Promise.resolve();
  if (!supported) return Promise.reject(Error('Нужен браузер с WebAssembly JSPI, например актуальный Chrome или Edge.'));
  dispose(); state='boot'; controls(); frames=0;
  phase('Подготовка Linux'); $('bar').style.width='2%';
  $('network-info').textContent='Подключение к интернет-шлюзу…';
  $('storage-info').textContent='Открытие диска профиля…';
  navigator.storage?.persist?.().catch(()=>{});
  worker=new Worker(new URL('./kernel-worker.js',import.meta.url),{type:'module'});
  const sender=worker;
  bootPromise = new Promise((resolve,reject)=>{
    function fail(message) {
      if(worker!==sender)return;
      const error=Error(String(message).split('\n')[0]);
      log(String(message)+'\n'); dispose();state='off';phase(error.message);controls();reject(error);
    }
    sender.onerror=e=>fail(e.message);
    sender.onmessage=({data:m})=>{
      if(sender!==worker)return;
      if(m.type.startsWith('desktop-')) {desktopMessage(m);return;}
      if(m.type.startsWith('http-')) {httpMessage(m);return;}
      if(m.type==='error'){fail(m.error);return;}
      if(m.type==='phase')phase(m.text);
      if(m.type==='console')log(m.text);
      if(m.type==='disk-progress'){
        $('download').textContent=(m.loaded/1048576).toFixed(1)+' / '+(m.total/1048576).toFixed(1)+' МиБ';
        $('bar').style.width=Math.max(5,Math.min(95,100*m.loaded/m.total))+'%';
      }
      if(m.type==='ready'){
        state='ready';controls();$('bar').style.width='100%';$('status').dataset.live='true';phase('Linux работает');
        window.flipperNavigate('/',false);setEquipment(m.devices);polling=setInterval(backgroundStatus,15000);resolve();
      }
      if(m.type==='app-started')window.flipperNavigate('/');
      if(m.type==='import-progress'){$('app-progress').value=m.loaded/m.total;result('app-result','Копирование · '+Math.round(m.loaded/m.total*100)+'%');}
      if(m.type==='network')$('network-info').textContent=m.online?'Интернет-шлюз подключён':'Интернет-шлюз недоступен';
      if(m.type==='storage')$('storage-info').textContent=m.persistent?'Диск открыт в этом браузере':'Диск открыт без сохранения';
      if(m.type==='saved')result('storage-info','Сохранено в '+new Date(m.at).toLocaleTimeString('ru-RU'));
      if(m.type==='save-error'){result('storage-info',m.error,true);log(m.error+'\n');}
      if(m.type==='operation'||m.type==='exec-result'){
        const op=operations.get(m.id);
        if(op){clearTimeout(op.timer);operations.delete(m.id);if(m.error)op.reject(Error(m.error));else op.resolve(m.value ?? m.result);}
      }
      if(m.type==='exited' && state!=='stopping')fail('Linux завершил работу');
    };
  });
  let devices;
  try{devices=JSON.parse(localStorage.getItem('flipper-one-devices-'+profile) || 'null');}catch{}
  worker.postMessage({type:'boot',profile,devices,diskName:$('test-disk').value});
  return bootPromise;
}
async function receive(file) {
  if (!file || queuedFile || busy || state==='stopping') return;
  try {validateApp(file);} catch(e) {result('app-result',e.message,true);return;}
  queuedFile=file;
  try{
    if (state!=='ready') {result('app-result',file.name+' · ожидает запуска Linux');await start();}
    busy=true;controls();$('app-progress').hidden=false;$('app-progress').value=0;
    const reply=await call('import',{file},300000);
    if(reply.opened)window.flipperNavigate('/');
    result('app-result',(reply.opened?'FlipCTL принял приложение':'Сохранено. FlipCTL сообщил')+' · '+file.name+(reply.reply?' · '+reply.reply:''),!reply.opened);
  }catch(e){result('app-result',e.message,true);}
  finally{busy=false;queuedFile=null;$('app-progress').hidden=true;$('app-file').value='';controls();}
}
$('pick-app').onclick=()=>$('app-file').click();$('app-file').onchange=e=>receive(e.target.files[0]);
$('try-app').onclick=async()=>{
  let file;
  busy=true;controls();result('app-result','Загрузка Hello World…');
  try{file=await helloExample();}catch(e){result('app-result',e.message,true);}
  finally{busy=false;controls();}
  if(file)await receive(file);
};
window.flipperDrop = files => {
  if(files.length===1)receive(files[0]);else result('app-result','Перетащите одно приложение за раз.',true);
};
for(const event of ['dragover','drop'])window.addEventListener(event,e=>{
  if(!e.dataTransfer?.types.includes('Files') || e.target.closest?.('#drop'))return;
  e.preventDefault();if(event==='drop')window.flipperDrop(e.dataTransfer.files);
});
const drop=$('drop');
for(const name of ['dragenter','dragover','dragleave','drop'])drop.addEventListener(name,e=>{
  e.preventDefault();drop.classList.toggle('drag',name==='dragenter'||name==='dragover');
  if(name==='drop'){if(e.dataTransfer.files.length===1)receive(e.dataTransfer.files[0]);else result('app-result','Перетащите одно приложение за раз.',true);}
});
for(const k of ['ethernet','wifi','charging','battery','display','peer']) $(k).onchange = () => {
  const field=$(k);
  adjust({[k]:field.type==='checkbox'?field.checked:k==='battery'?Number(field.value):field.value});
};
$('battery').oninput=()=>$('level').textContent=$('battery').value+'%';
$('detach').onclick=()=>adjust({display:'off'});
for(const p of ['flipper','kde']) $('profile-'+p).onclick=async()=>{
  if(profile===p||busy)return;
  try{const running=state==='ready';if(running)await stop();profile=p;try{localStorage.setItem('flipper-one-profile',p);}catch{}profileUI();controls();if(running)await start();}
  catch(e){phase(e.message);}
};
$('start').onclick=async()=>{try{if(state==='ready')await stop();await start();}catch(e){phase(e.message);}};
$('stop').onclick=()=>stop().catch(e=>log(e.message+'\n'));
$('save').onclick=async()=>{busy=true;controls();try{await call('save');}catch(e){result('storage-info',e.message,true);}finally{busy=false;controls();}};
$('home').onclick=()=>window.flipperNavigate('/');$('apps').onclick=()=>window.flipperNavigate('/apps');
function terminal(open){$('console').hidden=!open;$('terminal').setAttribute('aria-expanded',String(open));if(open)$('command').focus();}
$('terminal').onclick=()=>terminal($('console').hidden);$('close-console').onclick=()=>terminal(false);
$('command-form').onsubmit=async e=>{
  e.preventDefault();const cmd=$('command').value.trim();if(!cmd||state!=='ready')return;
  $('command').value='';log('\n$ '+cmd+'\n');
  try{const r=await call('exec',{command:cmd},300000);log(r.stdout+r.stderr+'\n[exit '+r.exitCode+']\n');}catch(err){log(err.message+'\n');}
};
addEventListener('pagehide',()=>{if(state==='ready')worker?.postMessage({type:'save'});});
function diskList(){
  try{return JSON.parse(localStorage.getItem('flipper-disks-'+profile)||'[]');}catch{return [];}
}
function loadDisks(){
  const select=$('test-disk'); select.replaceChildren(new Option('Основной',profile==='kde'?'flipper-one-kde':'flipper-one-lab'));
  for(const d of diskList())select.add(new Option(d.label,d.id));
  try{const active=localStorage.getItem('flipper-active-disk-'+profile);if([...select.options].some(o=>o.value===active))select.value=active;}catch{}
}
function download(blob,name){
  const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),4000);
}
function screenPNG(desktop){
  const canvas=desktop?$('desktop').querySelector('canvas'):$('device').contentDocument?.querySelector('#panel');
  if(!canvas){result('disk-result','Экран ещё не готов.',true);return;}
  canvas.toBlob(blob=>{if(blob)download(blob,'flipper-'+(desktop?'desktop':'panel')+'.png');},'image/png');
}
$('panel-png').onclick=()=>screenPNG(false);$('desktop-png').onclick=()=>screenPNG(true);
$('zoom').onclick=()=>{zoom=!zoom;$('zoom').setAttribute('aria-pressed',String(zoom));$('device').contentDocument?.body.classList.toggle('zoom',zoom);$('device').contentWindow.focus();};
$('test-disk').onchange=async()=>{
  const value=$('test-disk').value,wasRunning=state==='ready';
  try{if(wasRunning)await stop();localStorage.setItem('flipper-active-disk-'+profile,value);if(wasRunning)await start();}
  catch(e){result('disk-result',e.message,true);loadDisks();}
};
async function diskAction(file){
  if(busy||state==='boot'||state==='stopping')return;
  let tool;
  try{
    if(state==='ready')await stop();busy=true;controls();
    result('disk-result',file?'Открытие копии…':'Подготовка копии…');
    tool=new Worker(new URL('./kernel-worker.js',import.meta.url),{type:'module'});
    const value=await new Promise((resolve,reject)=>{
      tool.onerror=e=>reject(Error(e.message));
      tool.onmessage=({data:m})=>{if(m.type==='operation'){if(m.error)reject(Error(m.error));else resolve(m.value);}};
      tool.postMessage({type:file?'restore-disk':'backup-disk',id:1,profile,diskName:$('test-disk').value,file});
    });
    if(file){
      const label=file.name.replace(/\.f1disk$/i,'')+' · '+new Date().toLocaleTimeString('ru-RU');
      localStorage.setItem('flipper-disks-'+profile,JSON.stringify([...diskList(),{id:value,label}]));
      localStorage.setItem('flipper-active-disk-'+profile,value);loadDisks();result('disk-result','Копия открыта. Нажмите «Включить».');
    }else{download(value,'flipper-'+profile+'-'+new Date().toISOString().slice(0,10)+'.f1disk'); result('disk-result','Копия диска подготовлена.');}
  }catch(e){result('disk-result',e.message,true);}
  finally{tool?.terminate();busy=false;controls();$('restore-file').value='';}
}
$('backup').onclick=()=>diskAction();$('restore').onclick=()=>$('restore-file').click();
$('restore-file').onchange=e=>{if(e.target.files[0])diskAction(e.target.files[0]);};
for(const a of document.querySelectorAll('a[href="firmware.html"],a[href="about.html"]'))a.addEventListener('click',async e=>{
  if(e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;
  if(busy||state==='boot'||state==='stopping'){e.preventDefault();return;}
  if(state==='ready'){e.preventDefault();try{await stop();location.href=a.href;}catch(err){phase(err.message);}}
});
profileUI();controls();
if(!supported)phase('Для этого профиля нужен Chrome или Edge с WebAssembly JSPI.');
