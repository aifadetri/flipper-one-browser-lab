#!/bin/bash
# Run in a disposable Debian ARM64 build VM with gcc/meson/ninja and Wayland dev packages.
set -euo pipefail
# Build dependencies (Debian trixie): gcc g++ meson ninja-build pkg-config bison flex
# python3-mako python3-yaml libexpat1-dev libdrm-dev libwayland-dev
# libwayland-egl-backend-dev wayland-protocols libzstd-dev libelf-dev.
# Download and verify source before extracting into /tmp:
# curl -fL https://archive.mesa3d.org/mesa-25.0.7.tar.xz -o /tmp/mesa.tar.xz
printf '592272df3cf01e85e7db300c449df5061092574d099da275d19e97ef0510f8a6  /tmp/mesa.tar.xz\n' | sha256sum -c -
cd /tmp/mesa-25.0.7
meson setup build --prefix=/opt/flipper-web/mesa --libdir=lib --buildtype=release \
 -Db_ndebug=true -Dgallium-drivers=softpipe -Dvulkan-drivers= -Dllvm=disabled \
 -Dplatforms=wayland -Dglx=disabled -Degl=enabled -Dgbm=enabled \
 -Dgles1=disabled -Dgles2=enabled -Dopengl=true -Dglvnd=disabled \
 -Dvideo-codecs= -Dgallium-va=disabled -Dgallium-vdpau=disabled \
 -Dgallium-xa=disabled -Dgallium-nine=false -Dtools= -Dbuild-tests=false
ninja -C build -j4
DESTDIR=/tmp/flipper-mesa-runtime meson install -C build --strip
R=/tmp/flipper-mesa-runtime
mkdir -p "$R/opt/flipper-web/mesa/share/doc"
cp docs/license.rst "$R/opt/flipper-web/mesa/share/doc/LICENSE.rst"
printf 'Mesa 25.0.7, software Softpipe only; no LLVM or hardware drivers. Source: https://archive.mesa3d.org/mesa-25.0.7.tar.xz\n' > "$R/opt/flipper-web/mesa/share/doc/SOURCE.txt"
find "$R" -name '*.a' -delete
rm -rf "$R/opt/flipper-web/mesa/include" "$R/opt/flipper-web/mesa/lib/pkgconfig"
tar -C "$R" -czf /tmp/flipper-mesa-runtime.tar.gz .
