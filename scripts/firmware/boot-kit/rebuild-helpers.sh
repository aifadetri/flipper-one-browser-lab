#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
cd "$(dirname "$0")"
cc=${CC:-aarch64-linux-musl-gcc}
command -v "$cc" >/dev/null || { echo "Set CC to an ARM64 Linux musl cross compiler" >&2; exit 1; }
for name in app display desktop; do
    "$cc" -static -Os -fno-stack-protector -s -Wl,--build-id=none "src/$name-port.c" -o "bin/flipper-$name-port"
done
