#!/usr/bin/env python3
"""Identify a downloaded CNKI file without reading browser credentials.

PDF integrity is checked with pdftotext. CAJ variants are identified only by
their signature; this is not an integrity or readability check.
"""

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path


def inspect_file(path: Path) -> tuple[dict, int]:
    try:
        with path.open("rb") as stream:
            header = stream.read(1024)
        size = path.stat().st_size
    except OSError as exc:
        return {"status": "error", "reason": "read_error", "message": str(exc)}, 2

    if header.startswith(b"%PDF-"):
        pdftotext = shutil.which("pdftotext")
        if not pdftotext:
            return {"status": "unverified", "format": "pdf", "reason": "pdftotext_missing", "bytes": size}, 3
        try:
            result = subprocess.run(
                [pdftotext, str(path), "-"], stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL, timeout=120, check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return {"status": "unverified", "format": "pdf", "reason": "pdftotext_failed", "bytes": size}, 3
        if result.returncode:
            return {"status": "invalid", "format": "pdf", "reason": "pdf_parse_failed", "bytes": size}, 2
        return {"status": "valid", "format": "pdf", "verification": "pdftotext", "bytes": size}, 0

    # Community-documented CAJ family signatures; extensions alone are not evidence.
    signatures = ((b"CAJ", "CAJ"), (b"HN", "HN"), (b"KDH", "KDH"),
                  (b"TEB", "TEB"), (b"\xc8\x00\x00\x00", "C8"))
    for signature, variant in signatures:
        if header.startswith(signature):
            return {"status": "recognized_unverified", "format": "caj", "variant": variant,
                    "verification": "signature_only", "bytes": size}, 0

    return {"status": "invalid", "reason": "unknown_format", "bytes": size}, 2


def main() -> int:
    parser = argparse.ArgumentParser(description="Identify and check a downloaded CNKI PDF or CAJ")
    parser.add_argument("path", type=Path)
    args = parser.parse_args()
    result, status = inspect_file(args.path)
    print(json.dumps(result, ensure_ascii=False))
    return status


if __name__ == "__main__":
    sys.exit(main())
