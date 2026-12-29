"""Verify the archived runs, optionally restoring data and replay scripts into a new folder."""

import argparse
import csv
import hashlib
import re
import shutil
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", nargs="?", type=Path, help="New replay directory (must not exist)")
    output = parser.parse_args().output
    if output is not None:
        output.mkdir(exist_ok=False)

    with (ROOT / "manifest.csv").open(encoding="utf-8", newline="") as manifest:
        entries = list(csv.DictReader(manifest))
    if not entries or len({row["file"] for row in entries}) != len(entries):
        raise ValueError("Empty manifest or repeated filename")
    archives = sorted((ROOT / "archives").glob("*.zip"))
    if {f"archives/{path.name}" for path in archives} != {row["archive"] for row in entries}:
        raise ValueError("Archive list does not match manifest.csv")

    for path in archives:
        rows = [row for row in entries if row["archive"] == f"archives/{path.name}"]
        with ZipFile(path) as zipped:
            if sorted(zipped.namelist()) != sorted(row["file"] for row in rows):
                raise ValueError(f"Unexpected contents in {path.name}")
            for row in rows:
                name = row["file"]
                if not re.fullmatch(r"[\w-]+\.json", name):
                    raise ValueError(f"Invalid filename {name}")
                data = zipped.read(name)
                if len(data) != int(row["bytes"]) or hashlib.sha256(data).hexdigest() != row["sha256"]:
                    raise ValueError(f"Verification failed for {name}")
                if output is not None:
                    with (output / name).open("xb") as target:
                        target.write(data)

    if output is not None:
        for file in ROOT.iterdir():
            if file.is_file() and file.suffix in {".mjs", ".js", ".ts", ".json", ".jsonl", ".csv"}:
                shutil.copyfile(file, output / file.name)
    print(f"Verified {len(entries)} files across {len(archives)} archives.")


if __name__ == "__main__":
    main()
