"""Refresh official Flipper One image metadata for static hosting."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import re
import subprocess
from tempfile import NamedTemporaryFile
import os

BASE = "https://dl-linux-images.flipp.dev/full-img/"


def fetch(relative, optional=False):
    response = subprocess.check_output(
        ["curl", "--silent", "--show-error", "--retry", "2", "--max-time", "35",
         "--write-out", "\n%{http_code}", BASE + relative])
    body, status = response.rsplit(b"\n", 1)
    if optional and status in (b"404", b"410"):
        return None
    if status != b"200":
        raise ValueError(f"{relative} returned HTTP {status.decode()}")
    return json.loads(body)


def release(number):
    meta = fetch(f"{number}/manifest.json", optional=True)
    if meta is None:
        return None
    info = meta["build"]
    if info["number"] != number or info["builder"] != "full-img":
        raise ValueError(f"Unexpected build manifest for {number}")
    images = [file for file in meta["files"] if re.fullmatch(rf"debian-\d+-flipper-one-{number}\.img\.zst", file["path"])]
    if not images:
        return None
    image, = images
    return {"build": number, "built": info["timestamp"], "size": image["size"], "sha256": image["sha256"],
            "url": f"{BASE}{number}/{image['path']}", "manifest": f"{BASE}{number}/manifest.json",
            "source": info["url"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    args = parser.parse_args()
    catalog = fetch("manifest.json")
    numbers = sorted({int(item["name"].rstrip("/")) for item in catalog["directories"]
                      if item["name"].rstrip("/").isdecimal()}, reverse=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        releases = [entry for entry in pool.map(release, numbers) if entry]
    payload = {"index": BASE + "manifest.json", "builds": releases}
    args.destination.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=args.destination.parent, delete=False) as out:
        json.dump(payload, out, indent=2)
        out.write("\n")
    os.replace(out.name, args.destination)
    print(len(releases), "official images indexed at", args.destination)


if __name__ == "__main__":
    main()
