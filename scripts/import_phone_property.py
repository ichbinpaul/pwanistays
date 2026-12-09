#!/usr/bin/env python3
"""Turn one PwaniStays phone ZIP into a new Windows uploader property folder."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time
from uuid import UUID
from zipfile import BadZipFile, ZipFile

DEFAULT_ROOT = Path(r"D:\AirbnbMedia\properties")
AREAS = frozenset("bamburi diani kikambala kilifi malindi mombasa mtwapa nyali shanzu vipingo watamu".split())
CATEGORIES = frozenset(["studios", "villas", *(f"{n}_bedrooms" for n in range(1, 6))])
EXTENSIONS = frozenset("jpeg png webp avif gif heic heif".split())
HEIF = frozenset(("heic", "heif"))
MANIFEST = "pwanistays-property.json"
CAPTION = "caption.txt"
RECEIPT = ".pwani-phone-import.json"
MAX_IMAGE = 50 * 1024**2
MAX_PACK = 2 * 1024**3


class PackError(Exception):
    pass


def read_text(archive, name, limit):
    info = archive.getinfo(name)
    if not 0 < info.file_size <= limit:
        raise PackError(f"{name} is empty or too large.")
    return archive.read(info).decode("utf-8")


def read_pack(archive):
    try:
        data = json.loads(read_text(archive, MANIFEST, 1024**2))
        caption = read_text(archive, CAPTION, 32 * 1024)
        if type(data["version"]) is not int or data["version"] != 1:
            raise PackError("This property ZIP version is unsupported.")
        if str(UUID(data["id"])) != data["id"]:
            raise PackError("This property ZIP has an invalid ID.")
        if data["area"] not in AREAS or data["category"] not in CATEGORIES:
            raise PackError("Choose a supported area and category in the phone tool.")
        if not re.fullmatch(r"[a-z0-9]+(?:_[a-z0-9]+)*", data["host"]) or len(data["host"]) > 48:
            raise PackError("This property ZIP has an invalid host folder name.")
        photos = data["photos"]
        if not isinstance(photos, list) or not photos:
            raise PackError("This property ZIP has no photos.")
        entries = archive.infolist()
        expected = {MANIFEST, CAPTION}
        output_names = []
        for n, name in enumerate(photos, 1):
            stem, extension = name.rsplit(".", 1)
            if stem != f"{n:02d}" or extension not in EXTENSIONS:
                raise PackError("This ZIP has invalid photo filenames or ordering.")
            expected.add(name)
            output_names.append(f"{stem}.jpeg" if extension in HEIF else name)
        if len(entries) != len(expected) or {info.filename for info in entries} != expected:
            raise PackError("This ZIP contains unexpected or duplicated files.")
        photo_infos = [archive.getinfo(name) for name in photos]
        if any(not 0 < info.file_size <= MAX_IMAGE for info in photo_infos):
            raise PackError("A photo is empty or exceeds 50 MiB.")
        if sum(info.file_size for info in photo_infos) > MAX_PACK:
            raise PackError("The photos exceed the 2 GiB pack limit.")
        first_line = caption.splitlines()[0].strip()
        if not first_line:
            raise PackError("Put the listing title on the first line of caption.txt.")
        return data, caption, photo_infos, output_names
    except (KeyError, TypeError, ValueError, AttributeError, IndexError) as error:
        raise PackError("Choose a valid ZIP from the PwaniStays phone tool.") from error


def verify_signature(head, ext):
    if ext == "jpeg":
        return head.startswith(b"\xff\xd8\xff")
    if ext == "png":
        return head.startswith(b"\x89PNG\r\n\x1a\n")
    if ext == "webp":
        return head.startswith(b"RIFF") and head[8:12] == b"WEBP"
    if ext == "gif":
        return head.startswith((b"GIF87a", b"GIF89a"))
    if ext == "avif":
        return head[4:8] == b"ftyp" and (b"avif" in head[8:64] or b"avis" in head[8:64])
    return head[4:8] == b"ftyp"


def convert_heif(original, output):
    try:
        from PIL import Image, ImageOps
        from pillow_heif import register_heif_opener
    except ImportError as error:
        raise PackError(
            "This ZIP includes an iPhone HEIC photo. Install HEIC support with the included setup "
            "shortcut, then import the same ZIP again."
        ) from error
    register_heif_opener()
    try:
        with Image.open(original) as image:
            ImageOps.exif_transpose(image).convert("RGB").save(output, "JPEG", quality=94)
    except (OSError, ValueError) as error:
        raise PackError(f"Could not convert {original.name} to JPEG. The original remains in the ZIP.") from error
    if output.stat().st_size > MAX_IMAGE:
        raise PackError(f"The JPEG for {original.name} exceeds 50 MiB.")


def copy_photo(archive, info, stage, output_name):
    ext = info.filename.rsplit(".", 1)[1]
    destination = stage / output_name
    if ext in HEIF:
        destination = stage.parent / info.filename
    with archive.open(info) as source, destination.open("xb") as output:
        head = source.read(64)
        if not verify_signature(head, ext):
            raise PackError(f"{info.filename} contains a different image format than its extension.")
        output.write(head)
        shutil.copyfileobj(source, output, length=256 * 1024)
    if ext in HEIF:
        convert_heif(destination, stage / output_name)
        destination.unlink()


@contextmanager
def import_lock(path):
    with path.open("a+b") as handle:
        if not handle.tell():
            handle.write(b"\x00")
            handle.flush()
        handle.seek(0)
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, 1)
            unlock = lambda: msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
            unlock = lambda: fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        try:
            yield
        finally:
            handle.seek(0)
            unlock()


def target_folder(parent, data):
    last_number = 0
    for entry in parent.iterdir():
        match = re.match(r"^unit(\d+)(?:_|$)", entry.name, re.I)
        if not match:
            continue
        last_number = max(last_number, int(match[1]))
        if entry.is_symlink() or not entry.is_dir() or entry.resolve() != entry:
            continue
        marker = entry / RECEIPT
        if marker.is_file() and not marker.is_symlink() and marker.stat().st_size <= 1024:
            if marker.read_text(encoding="ascii", errors="replace").strip() == data["id"]:
                return entry, True
    return parent / f"unit{last_number + 1}_{data['host']}", False


def import_pack(path, root):
    root = root.resolve(strict=True)
    if not root.is_dir():
        raise PackError("Choose the folder your property uploader scans.")
    stage_root = root.parent / ".pwanistays-phone-stage"
    stage_root.mkdir(exist_ok=True)
    if stage_root.resolve() != stage_root or stage_root.is_symlink():
        raise PackError("Use a regular local folder for the import workspace.")

    try:
        with ZipFile(path) as archive:
            data, caption, infos, names = read_pack(archive)
            parent = root / data["area"] / data["category"]
            with import_lock(stage_root / "import.lock"):
                for directory in (parent.parent, parent):
                    directory.mkdir(exist_ok=True)
                    if directory.resolve() != directory or directory.is_symlink():
                        raise PackError("The destination area and category must be regular folders.")
                existing, imported = target_folder(parent, data)
                if imported:
                    return existing, len(names), True

            with tempfile.TemporaryDirectory(prefix="pack-", dir=stage_root) as work:
                stage = Path(work) / "property"
                stage.mkdir()
                for info, name in zip(infos, names):
                    copy_photo(archive, info, stage, name)
                (stage / CAPTION).write_text(caption, encoding="utf-8")
                (stage / RECEIPT).write_text(data["id"] + "\n", encoding="ascii")

                with import_lock(stage_root / "import.lock"):
                    target, imported = target_folder(parent, data)
                    if not imported:
                        os.rename(stage, target)
                    return target, len(names), imported
    except (BadZipFile, NotImplementedError, RuntimeError) as error:
        raise PackError("The ZIP could not be read. Download or sync the entire ZIP and try again.") from error


def import_message(result):
    path, count, imported = result
    if imported:
        return f"This ZIP was already imported into:\n{path}"
    return f"Saved {count} photos and caption.txt in:\n{path}"


def choose_pack(root):
    import tkinter as tk
    from tkinter import filedialog, messagebox

    window = tk.Tk()
    window.withdraw()
    try:
        downloads = Path.home() / "Downloads"
        selected = filedialog.askopenfilename(
            title="Choose a PwaniStays ZIP", filetypes=[("ZIP property packs", "*.zip")],
            initialdir=str(downloads) if downloads.is_dir() else str(Path.home()),
        )
        if not selected:
            return
        if not root.is_dir():
            folder = filedialog.askdirectory(title="Choose the Windows uploader's properties folder")
            if not folder:
                return
            root = Path(folder)
        result = import_pack(Path(selected), root)
        if os.name == "nt" and not result[2]:
            if messagebox.askyesno("Property folder saved", import_message(result) + "\n\nStart the existing daily property sync now?"):
                try:
                    subprocess.run(["schtasks.exe", "/Run", "/TN", "PwaniStays Daily Property Sync"],
                                   check=True, capture_output=True)
                    messagebox.showinfo("Sync requested", "Windows accepted the sync request. Check the existing uploader log for its result.")
                except (OSError, subprocess.CalledProcessError):
                    messagebox.showwarning("Property folder saved", "Windows could not start the scheduled task. The folder is ready for your usual uploader.")
        else:
            messagebox.showinfo("Property folder", import_message(result))
    except (OSError, PackError) as error:
        messagebox.showerror("Import stopped", str(error))
    finally:
        window.destroy()


def watch(directory, root):
    settled, handled = {}, set()
    print(f"Watching {directory} for PwaniStays ZIPs. Press Ctrl+C to stop.", flush=True)
    while True:
        for path in sorted(directory.glob("pwanistays-*.zip")):
            try:
                stat = path.stat()
            except OSError:
                continue
            stamp = (path, stat.st_mtime_ns, stat.st_size)
            if stamp in handled or settled.get(path) != stamp:
                settled[path] = stamp
                continue
            try:
                print(import_message(import_pack(path, root)), flush=True)
            except (OSError, PackError) as error:
                print(f"{path.name}: {error}", file=sys.stderr, flush=True)
            handled.add(stamp)
        time.sleep(6)


def choose_watch_folder():
    import tkinter as tk
    from tkinter import filedialog

    window = tk.Tk()
    window.withdraw()
    try:
        folder = filedialog.askdirectory(title="Choose the synced folder receiving PwaniStays ZIPs")
        return Path(folder) if folder else None
    finally:
        window.destroy()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pack", nargs="?", type=Path)
    parser.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--watch", type=Path, metavar="FOLDER")
    mode.add_argument("--choose-watch", action="store_true")
    args = parser.parse_args()
    if args.pack and (args.watch or args.choose_watch):
        parser.error("Choose a single ZIP or a watched folder.")
    try:
        if args.watch or args.choose_watch:
            selected = args.watch or choose_watch_folder()
            if selected is None:
                return 0
            directory = selected.resolve(strict=True)
            if not directory.is_dir() or not args.root.is_dir():
                raise PackError("Both the watched folder and the existing properties root must exist.")
            watch(directory, args.root)
        elif args.pack:
            print(import_message(import_pack(args.pack, args.root)))
        else:
            choose_pack(args.root)
    except KeyboardInterrupt:
        return 0
    except (PackError, OSError) as error:
        print(f"Import stopped: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
