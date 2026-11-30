// SPDX-License-Identifier: MIT
export const maxAppSize = 128 * 1024 * 1024;

export async function helloExample() {
  const name='hello-aarch64.fap.AppImage';
  const response=await fetch(new URL('./examples/hello/'+name,import.meta.url));
  if(!response.ok)throw Error('Не удалось скачать Hello World');
  const bytes=await response.arrayBuffer();
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
  if(hash!=='3016b901ac62073c1445ac015f7eb7392d8c2544008ed78385b858ad6e88dd72')throw Error('Контрольная сумма Hello World не совпала с каталогом Flipper.');
  return new File([bytes],name);
}

export function validateApp(file) {
  const name = file?.name || '';
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _.()+-]*\.(?:AppImage|fap\.(?:py|js|lua|sh))$/u.test(name) || new TextEncoder().encode(name).length > 180)
    throw Error('Выберите ARM64 AppImage или скрипт Flipper с расширением .fap.py, .fap.js, .fap.lua либо .fap.sh.');
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > maxAppSize)
    throw Error('Размер приложения должен быть от 1 байта до 128 МиБ.');
}

export async function importApp(vm, file, progress) {
  validateApp(file);
  if (file.name.endsWith('.AppImage')) {
    const head = new Uint8Array(await file.slice(0, 20).arrayBuffer());
    if (head.length < 20 || head[0] !== 127 || head[1] !== 69 || head[2] !== 76 || head[3] !== 70 ||
        head[4] !== 2 || head[5] !== 1 || head[18] !== 183 || head[19] !== 0)
      throw Error('Для этой сборки нужен AppImage с исполняемым файлом Linux ARM64.');
  }
  const exec = async (args, input) => {
    const r = await vm.exec('/bin/sh', args, {user:'user', input});
    if (r.exitCode !== 0) throw Error((r.stderr || r.stdout || 'Ошибка записи в гостевой диск').trim());
    return r.stdout.trim();
  };
  const folder = '/home/user/Apps/Local';
  const path = folder + '/' + file.name;
  const temp = await exec(['-ec', 'mkdir -p -- "$1"; mktemp "$1/.upload.XXXXXXXX"', 'import', folder]);
  const step = 2 * 1024 * 1024;
  try {
    for (let offset = 0; offset < file.size; offset += step) {
      const bytes = new Uint8Array(await file.slice(offset, offset + step).arrayBuffer());
      await exec(['-ec', 'cat >> "$1"', 'import', temp], bytes);
      progress(Math.min(file.size, offset + step), file.size);
    }
    await exec(['-ec', 'test "$(wc -c < "$1")" -eq "$3"; chmod 755 "$1"; mv -fT -- "$1" "$2"', 'import', temp, path, String(file.size)]);
  } finally {
    await exec(['-c','rm -f -- "$1"','import',temp]).catch(() => {});
  }
  const result = await vm.exec('/usr/bin/env', [
    'HOME=/home/user','XDG_RUNTIME_DIR=/run/flipctl-web','/usr/bin/flipctl','open',path
  ], {user:'user'});
  return {path, opened:result.exitCode === 0, reply:(result.stderr || result.stdout).trim()};
}
