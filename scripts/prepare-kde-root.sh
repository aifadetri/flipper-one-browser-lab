#!/bin/bash
set -euo pipefail
# Stage the original unkernel/Flipper browser root in /tmp/flipper-kde-root.
# Bind /dev, /proc and /sys, provide DNS, and install from Debian trixie:
# apt-get install --no-install-recommends plasma-desktop plasma-workspace kwin-x11
#   konsole dolphin dbus-x11 tigervnc-standalone-server tigervnc-tools
#   xfonts-base fonts-dejavu-core
# Use policy-rc.d returning 101 while installing. Run only in a disposable ARM64 VM.
R=/tmp/flipper-kde-root
cat > "$R/usr/local/bin/start-kde-web" <<'SCRIPT'
#!/bin/bash
set -eu
export HOME=/home/user USER=user LOGNAME=user DISPLAY=:1
export XDG_RUNTIME_DIR=/run/user/1000 XDG_SESSION_TYPE=x11
export XDG_CURRENT_DESKTOP=KDE XDG_SESSION_DESKTOP=KDE KDE_FULL_SESSION=true KDE_SESSION_VERSION=6
export QT_QUICK_BACKEND=software QT_XCB_GL_INTEGRATION=none QT_X11_NO_MITSHM=1
export KWIN_COMPOSE=N LIBGL_ALWAYS_SOFTWARE=1 SDL_AUDIODRIVER=dummy
unset SESSION_MANAGER DBUS_SESSION_BUS_ADDRESS
mkdir -p "$XDG_RUNTIME_DIR" "$HOME/.config" "$HOME/Desktop" "$HOME/Documents"
chmod 700 "$XDG_RUNTIME_DIR"
if [ ! -f "$HOME/.config/startkderc" ]; then printf '[General]\nsystemdBoot=false\n' > "$HOME/.config/startkderc"; fi
Xtigervnc :1 -geometry 1280x720 -depth 24 -localhost yes -SecurityTypes None -AlwaysShared -rfbport 5900 -desktop 'Flipper One KDE' -nolisten tcp > /tmp/kde-vnc.log 2>&1 &
for i in $(seq 1 100); do [ -S /tmp/.X11-unix/X1 ] && break; sleep 0.1; done
exec dbus-run-session -- startplasma-x11
SCRIPT
chmod 755 "$R/usr/local/bin/start-kde-web"
cat > "$R/usr/local/sbin/start-kde-profile" <<'SCRIPT'
#!/bin/bash
set -eu
mkdir -p /run/dbus /run/user/1000 /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
chown user:user /run/user/1000
chmod 700 /run/user/1000
[ -s /etc/machine-id ] || rm -f /etc/machine-id
dbus-uuidgen --ensure=/etc/machine-id
[ -S /run/dbus/system_bus_socket ] || dbus-daemon --system --fork
exec runuser -u user -- /usr/local/bin/start-kde-web
SCRIPT
chmod 755 "$R/usr/local/sbin/start-kde-profile"
sed -i 's@/usr/local/bin/start-flipper-web > /tmp/flipctl.log 2>\&1 \&@/usr/local/sbin/start-kde-profile > /tmp/kde.log 2>\&1 \&@;s/^rc N 2$/: # Desktop starts its own D-Bus and session/' "$R/usr/local/sbin/kw-init"
printf 'flipper-browser-kde-plasma-6.3\n' > "$R/usr/lib/kw-image"
chroot "$R" fc-cache -f >/tmp/kde-font-cache.log 2>&1
chroot "$R" apt-get clean
rm -rf "$R/var/lib/apt/lists/"* "$R/var/log/"* "$R/tmp/"*
# Preserve Debian copyright notices, drop translated manuals and package docs.
find "$R/usr/share/doc" -type f ! -name copyright -delete
rm -rf "$R/usr/share/man" "$R/usr/share/info" "$R/usr/share/locale"
# Keep application translations (Qt/KDE) as supplied; user data is empty.
: > "$R/etc/machine-id"
rm -f "$R/var/lib/dbus/machine-id"
# No bind-mounted kernel/dev files are included in the image.
umount "$R/proc" "$R/sys" "$R/dev"
# Browser desktop: omit hardware drivers, compiler, and oversized wallpaper variants.
rm -f "$R/usr/lib/aarch64-linux-gnu/"libLLVM* "$R/usr/lib/aarch64-linux-gnu/"libz3* "$R/usr/lib/aarch64-linux-gnu/"libgallium*
rm -rf "$R/usr/lib/aarch64-linux-gnu/dri" "$R/usr/libexec/gcc"
find "$R/usr/share/wallpapers" -type f -name '*.png' ! -name '1280x720.png' ! -name '1280x800.png' ! -name 'screenshot.png' -delete
mkfs.erofs -z zstd,level=9 -C131072 -Efragments -L kwroot /tmp/flipper-kde.erofs "$R" > /tmp/kde-erofs.log 2>&1
ls -lh /tmp/flipper-kde.erofs
du -sxh "$R"
