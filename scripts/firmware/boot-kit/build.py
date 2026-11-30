#!/usr/bin/env python3
"""Rebuild the small Flipper One 2507 browser initramfs from verified upstream packages."""
import argparse
import gzip
import hashlib
import io
import json
import shutil
import stat
import subprocess
import tarfile
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parent
args = argparse.ArgumentParser(__doc__)
args.add_argument('--cache', type=Path, default=root / '.packages')
args.add_argument('--out', type=Path, default=Path('initramfs-2507.gz'))
opts = args.parse_args()
opts.cache.mkdir(parents=True, exist_ok=True)

def package(label, spec):
    path = opts.cache / (label + '.deb')
    if not path.is_file():
        with urllib.request.urlopen(spec['url'], timeout=120) as src, path.with_suffix('.part').open('wb') as dst:
            shutil.copyfileobj(src, dst)
        path.with_suffix('.part').replace(path)
    if hashlib.sha256(path.read_bytes()).hexdigest() != spec['sha256']:
        raise ValueError('Package checksum mismatch: ' + str(path))
    return path

def extract(deb, directory):
    if shutil.which('dpkg-deb'):
        subprocess.run(['dpkg-deb','-x',str(deb),str(directory)],check=True)
    elif shutil.which('bsdtar'):
        # Only the members below are used. Upstream packages are SHA-256 pinned.
        member = next(m for m in subprocess.check_output(['bsdtar','-tf',str(deb)],text=True).splitlines() if m.startswith('data.tar'))
        payload=subprocess.check_output(['bsdtar','-xOf',str(deb),member])
        with tarfile.open(fileobj=io.BytesIO(payload),mode='r:*') as tar:
            for m in tar:
                if not m.isfile():continue
                name=m.name.removeprefix('./')
                if not name or name.startswith('/') or '..' in Path(name).parts:raise ValueError('Unsafe archive path')
                dest=directory/name;dest.parent.mkdir(parents=True,exist_ok=True)
                with dest.open('wb') as stream:shutil.copyfileobj(tar.extractfile(m),stream)
    else:
        raise SystemExit('Install dpkg-deb or bsdtar')

archive=bytearray()
def put(name, mode, data=b'', major=0, minor=0):
    byte_name=name.encode()+b'\0'
    fields=(put.inode,mode,0,0,1,0,len(data),0,0,major,minor,len(byte_name),0)
    head=b'070701'+b''.join(f'{item:08x}'.encode() for item in fields)+byte_name
    archive.extend(head+bytes(-len(head)%4)+data+bytes(-len(data)%4))
    put.inode+=1
put.inode=1
with TemporaryDirectory() as temp:
    base=Path(temp)
    specs=json.loads((root/'packages.json').read_text())
    for label,spec in specs.items():
        folder=base/label;folder.mkdir()
        extract(package(label,spec),folder)
    for name in ['.','bin','modules','dev','sys','proc','newroot','tmp','run']:
        put(name,stat.S_IFDIR|(0o1777 if name=='tmp' else 0o755))
    put('dev/console',stat.S_IFCHR|0o600,major=5,minor=1)
    put('dev/null',stat.S_IFCHR|0o666,major=1,minor=3)
    put('bin/busybox',stat.S_IFREG|0o755,(base/'busybox'/specs['busybox']['member']).read_bytes())
    put('bin/sh',stat.S_IFLNK|0o777,b'busybox')
    put('init',stat.S_IFREG|0o755,(root/'src/lab-init-display').read_bytes())
    for n in ['virtio_mmio','virtio_console','virtio_blk','failover','net_failover','virtio_net','fuse']:
        [p]=(base/'kernel').rglob(n+'.ko')
        put('modules/'+p.name,stat.S_IFREG|0o644,p.read_bytes())
    for n in ['flipper-app-port','flipper-display-port']:
        put(n,stat.S_IFREG|0o755,(root/'bin'/n).read_bytes())
    for name,p in [('desktop-session',root/'src/desktop-session'),('flipper-desktop-port',root/'bin/flipper-desktop-port'),('quick-dhcp',root/'src/quick-dhcp'),('panel-session',root/'src/panel-session'),('sway',root/'src/sway'),('sway.conf',root/'src/sway.conf'),('ethernet',root/'src/ethernet'),('power',root/'src/power'),('Xtigervnc',base/'tigervnc-standalone-server/usr/bin/Xtigervnc'),('kwin_x11',base/'kwin-x11/usr/bin/kwin_x11'),('quick-flipper-init',root/'src/quick-flipper-init')]:
        put(name,stat.S_IFREG|0o755,p.read_bytes())
    put('TRAILER!!!',0)
with opts.out.open('wb') as stream:
    stream.write(gzip.compress(bytes(archive),compresslevel=9,mtime=0))
print(hashlib.sha256(opts.out.read_bytes()).hexdigest(),opts.out)
