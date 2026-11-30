#!/bin/bash
set -euo pipefail
R=/tmp/flipper-web-root
install -d "$R/usr/local/bin" "$R/home/user/Apps" "$R/usr/share/doc/flipper-one-web"
cat > "$R/usr/local/bin/start-flipper-web" <<'SH'
#!/bin/bash
mkdir -p /run/flipctl-web /home/user/Apps
chown user:user /run/flipctl-web /home/user/Apps
chmod 700 /run/flipctl-web
exec runuser -u user -- env HOME=/home/user XDG_RUNTIME_DIR=/run/flipctl-web WLR_RENDERER=pixman LIBGL_ALWAYS_SOFTWARE=1 FLIPCTL_KEYLOG=1 /usr/bin/flipctl --headless --remote 127.0.0.1:8899 --assets /usr/share/flipctl/assets/remote
SH
chmod 755 "$R/usr/local/bin/start-flipper-web"
python3 - "$R" <<'PY'
from pathlib import Path
import sys
r=Path(sys.argv[1]);p=r/'usr/local/sbin/kw-init';s=p.read_text();s=s.replace('\nkwtty\n','\nkwtty\n/usr/local/bin/start-flipper-web > /tmp/flipctl.log 2>&1 &\n');p.write_text(s)
(r/'etc/hostname').write_text('flipper-web\n')
(r/'usr/lib/kw-distro').write_text('flipper\n')
(r/'usr/lib/kw-image').write_text('flipper-one-862-web-v1\n')
(r/'usr/share/doc/flipper-one-web/README').write_text('Original FlipCTL binary and remote assets from official Flipper OS ospack build 862. Debian 13 browser runtime from unkernel v0.3.0-261129-61519ce. This is not a full hardware emulator.\nhttps://github.com/flipperdevices/flipctl-slint\nhttps://github.com/pithings/unkernel\n')
PY
# No account data or SSH identities from the author's VM is copied.
rm -f "$R/etc/machine-id" "$R/var/lib/dbus/machine-id"
mkfs.erofs -z zstd,level=9 -C131072 -Efragments -L kwroot /tmp/flipper-web.erofs "$R" >/tmp/mkfs-web.log 2>&1
ls -lh /tmp/flipper-web.erofs
