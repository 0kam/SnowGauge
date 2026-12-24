#!/usr/bin/env python3
"""Compile SnowGauge storage functions against the SDK's LittleFS on a RAM NOR."""
from pathlib import Path
import argparse
import subprocess
import tempfile

here = Path(__file__).resolve().parent
src = here.parent / "src"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("littlefs", type=Path, help="NCS modules/fs/littlefs directory")
parser.add_argument("--compare", help="also test a pre-fix Git revision, e.g. feaf308")
args = parser.parse_args()
lfs = args.littlefs
source = (src / "storage.c").read_text()


def append_functions(text):
    start = "static int file_size" if "static int file_size" in text else "static int lfs_append("
    return text[text.index(start):text.index("/* ---- public ---- */")]


code = source[source.index("static void note_record"):source.index("static void checkpoint_faults")]
code += source[source.index("static int (*media_read)"):source.index("static bool is_record_file")]
code += append_functions(source)
if args.compare:
    previous = subprocess.check_output(
        ["git", "show", f"{args.compare}:firmware/src/storage.c"], cwd=here, text=True)
    code += "\n#define COMPARE\n#define file_size old_size\n#define lfs_append_once old_once\n"
    code += "#define lfs_append old_append\n" + append_functions(previous) + "\n#undef lfs_append\n"

with tempfile.TemporaryDirectory(prefix="sg-storage-") as tmp:
    base = Path(tmp)
    (base / "zephyr").mkdir()
    (base / "zephyr/kernel.h").write_text("#pragma once\ntypedef int k_timeout_t;\n")
    (base / "storage.inc").write_text(code)
    exe = base / "storage"
    subprocess.run(["cc", "-std=c11", "-Wall", "-Wextra", "-Werror", "-O2",
                    "-DLFS_NO_DEBUG", "-DLFS_NO_WARN", "-DLFS_NO_ERROR", "-DLFS_NO_ASSERT",
                    "-I", base, "-I", src, "-I", lfs, here / "storage_faults.c",
                    lfs / "lfs.c", lfs / "lfs_util.c", "-o", exe], check=True)
    subprocess.run([exe], check=True)
