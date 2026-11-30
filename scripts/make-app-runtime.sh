#!/bin/bash
set -euo pipefail
R=/tmp/flipper-app-root
T=/tmp/flipper-app-runtime
mkdir -p "$T/usr/share/doc/flipper-web-runtime"
: > "$T/usr/share/doc/flipper-web-runtime/packages.tsv"
for deb in "$R"/var/cache/apt/archives/*.deb; do
 name=$(dpkg-deb -f "$deb" Package)
 case "$name" in libllvm19|libz3-4|mesa-libgallium|libgl1-mesa-dri|libegl-mesa0) continue;; esac
 dpkg-deb -x "$deb" "$T"
 printf '%s\t%s\n' "$name" "$(dpkg-deb -f "$deb" Version)" >> "$T/usr/share/doc/flipper-web-runtime/packages.tsv"
done
# Headless Sway uses Pixman, without hardware Mesa drivers or LLVM.
printf 'Software-only Wayland runtime for Flipper One Browser Lab. Debian trixie packages, upstream source packages from https://deb.debian.org/debian. All package copyrights are retained in /usr/share/doc.\n' > "$T/usr/share/doc/flipper-web-runtime/README"
mkdir -p "$T/etc/ld.so.conf.d"
printf '/usr/lib/aarch64-linux-gnu/pulseaudio\n' > "$T/etc/ld.so.conf.d/flipper-pulse.conf"
mkdir -p "$T/usr/share/sounds/sf3"
ln -sfn ../sf2/TimGM6mb.sf2 "$T/usr/share/sounds/sf3/default-GM.sf3"
tar -C "$T" -czf /tmp/flipper-app-runtime.tar.gz .
ls -lh /tmp/flipper-app-runtime.tar.gz
du -sh "$T"
