"""Prepare boot assets from a verified, untouched official Flipper One disk image.

Requires Python 3.10+, zstd, and the Python package dissect.btrfs.
Example: python prepare_image.py --build 2507 --archive image.img.zst --out media/2507
The root partition is sparse. An existing output directory is rejected.
"""

import argparse
import binascii
import gzip
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import struct
import subprocess
import tempfile

from dissect.btrfs import Btrfs


OFFICIAL = "https://dl-linux-images.flipp.dev/full-img/"
CHUNK = 1024 * 1024


def digest_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(CHUNK):
            digest.update(chunk)
    return digest.hexdigest()


def partition(header):
    sector_size = 512
    gpt = bytearray(header[sector_size:2 * sector_size])
    if gpt[:8] != b"EFI PART":
        raise ValueError("Missing GPT header")
    header_size, checksum = struct.unpack_from("<II", gpt, 12)
    gpt[16:20] = bytes(4)
    if not 92 <= header_size <= sector_size or binascii.crc32(gpt[:header_size]) != checksum:
        raise ValueError("Invalid GPT header checksum")
    lba, count, size, checksum = struct.unpack_from("<QIII", gpt, 72)
    offset = lba * sector_size
    table = header[offset:offset + count * size]
    if size < 128 or len(table) != count * size or binascii.crc32(table) != checksum:
        raise ValueError("Invalid GPT partition table")
    for i in range(count):
        entry = table[i * size:(i + 1) * size]
        if entry[:16] == bytes(16):
            continue
        name = entry[56:128].decode("utf-16-le").rstrip("\x00")
        if name == "root":
            first, last = struct.unpack_from("<QQ", entry, 32)
            if last < first:
                raise ValueError("Invalid GPT root partition length")
            return first * sector_size, (last - first + 1) * sector_size, i + 1
    raise ValueError("GPT has no root partition")


def extract_root(archive, output):
    decoder = subprocess.Popen(["zstd", "-dc", "--", str(archive)], stdout=subprocess.PIPE)
    try:
        prefix = decoder.stdout.read(CHUNK)
        start, length, number = partition(prefix)
        if start < len(prefix):
            raise ValueError("The root partition overlaps the saved GPT header")
        skip = start - len(prefix)
        while skip:
            data = decoder.stdout.read(min(CHUNK, skip))
            if not data:
                raise ValueError("Compressed archive ended before the root partition")
            skip -= len(data)
        zeros = bytes(CHUNK)
        remaining = length
        with output.open("xb") as disk:
            while remaining:
                data = decoder.stdout.read(min(CHUNK, remaining))
                if not data:
                    raise ValueError("Compressed archive ended inside the root partition")
                remaining -= len(data)
                if data == zeros[:len(data)]:
                    disk.seek(len(data), os.SEEK_CUR)
                else:
                    disk.write(data)
            disk.truncate(length)
        while decoder.stdout.read(CHUNK):
            pass
        if decoder.wait() != 0:
            raise ValueError("zstd reported a damaged archive")
        return {"partition": number, "offset": start, "size": length}
    finally:
        decoder.stdout.close()
        decoder.kill()
        decoder.wait()


def read_inode(inode):
    while inode.is_symlink():
        inode = inode.link_inode
    with inode.open() as source:
        return source.read()


def asset(directory, label, data):
    digest = hashlib.sha256(data).hexdigest()
    filename = f"{label}-{digest[:16]}"
    path = directory / filename
    if not path.exists():
        path.write_bytes(data)
    return {"path": filename, "size": len(data), "sha256": digest}


def get_profiles(root, directory):
    fs = Btrfs(root)
    top = fs.fs_tree
    boot = top.get("/boot")
    entries = boot.get("loader/entries")
    profiles = []
    serial_getty = "systemd.wants=serial-getty@hvc0.service"
    for name, obj in sorted(entries.iterdir(), key=lambda item: item[0]):
        if not name.endswith(".conf"):
            continue
        fields = {}
        for line in read_inode(obj).decode().splitlines():
            parts = line.strip().split(None, 1)
            if len(parts) == 2 and not parts[0].startswith("#"):
                fields[parts[0]] = parts[1]
        if not all(key in fields for key in ("version", "linux", "initrd")):
            continue
        config = read_inode(boot.get("config-" + fields["version"])).decode()
        if not re.search(r"^CONFIG_VIRTIO_BLK=[ym]$", config, re.MULTILINE):
            continue
        kernel_path = PurePosixPath(fields["linux"])
        initrd_path = PurePosixPath(fields["initrd"])
        if len(kernel_path.parts) < 3 or not kernel_path.parts[1].startswith("@"):
            raise ValueError(f"Cannot identify profile in {kernel_path}")
        if kernel_path.parts[:2] != initrd_path.parts[:2]:
            raise ValueError(f"Profile mismatch in boot entry {name}")
        subvol = kernel_path.parts[1]
        kernel = read_inode(top.get(str(kernel_path)))
        if kernel.startswith(b"\x1f\x8b"):
            kernel = gzip.decompress(kernel)
        initrd = read_inode(top.get(str(initrd_path)))
        profiles.append({
            "name": subvol[1:], "version": fields["version"],
            "kernel": asset(directory, "Image", kernel), "initrd": asset(directory, "initrd", initrd),
            "cmdline": f"root=UUID={fs.uuid} rootflags=subvol={subvol} rw rootwait console=tty0 console=hvc0 {serial_getty}",
        })
    if not profiles:
        raise ValueError("No profile has an ARM64 kernel with a VirtIO disk driver")
    return str(fs.uuid), profiles


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--build", type=int, required=True)
    parser.add_argument("--archive", type=Path, required=True, help="Official flipper-one .img.zst")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--manifest", type=Path, help="Saved official build manifest (otherwise downloaded)")
    args = parser.parse_args()
    if args.out.exists():
        parser.error("Output directory already exists")
    base = f"{OFFICIAL}{args.build}/"
    raw_manifest = args.manifest.read_bytes() if args.manifest else subprocess.check_output(
        ["curl", "--fail", "--silent", "--show-error", "--location", base + "manifest.json"])
    manifest = json.loads(raw_manifest)
    if manifest["build"]["number"] != args.build or manifest["build"]["builder"] != "full-img":
        raise ValueError("Unexpected official build manifest")
    source = next(f for f in manifest["files"] if re.fullmatch(
        rf"debian-\d+-flipper-one-{args.build}\.img\.zst", f["path"]))
    if args.archive.stat().st_size != source["size"] or digest_file(args.archive) != source["sha256"]:
        raise ValueError("This archive does not match the official manifest")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out.parent) as staging:
        staging = Path(staging)
        bundle = staging / "firmware"
        bundle.mkdir()
        disk = bundle / "root.btrfs"
        geometry = extract_root(args.archive, disk)
        with disk.open("rb") as guest:
            uuid, profiles = get_profiles(guest, bundle)
        result = {
            "build": args.build,
            "source": {"url": base + source["path"], "manifest": base + "manifest.json",
                       "size": source["size"], "sha256": source["sha256"]},
            "disk": {"path": disk.name, "uuid": uuid, "sha256": digest_file(disk), **geometry},
            "profiles": profiles,
        }
        (bundle / "firmware.json").write_text(json.dumps(result, indent=2) + "\n")
        (bundle / "official-manifest.json").write_bytes(raw_manifest)
        os.rename(bundle, args.out)
    print(args.out / "firmware.json")


if __name__ == "__main__":
    main()
