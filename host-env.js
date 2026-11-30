// Static hosts without a headers configuration can isolate this app's own scope.
export async function isolate() {
  if(crossOriginIsolated || !navigator.serviceWorker || !isSecureContext)return;
  if(navigator.serviceWorker.controller)return;
  const guard='flipper-isolation-reload';
  try {
    const reg=await navigator.serviceWorker.register(new URL('./isolation-sw.js',import.meta.url));
    await navigator.serviceWorker.ready;
    if(!reg.active || sessionStorage.getItem(guard))return;
    sessionStorage.setItem(guard,'1');
    location.reload();
    await new Promise(()=>{});
  }catch{}
}
