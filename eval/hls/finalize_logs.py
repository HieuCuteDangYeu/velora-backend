#!/usr/bin/env python3
"""Turn the plain session logs written by run_sessions.cjs into the committed sessions-<kind>.jsonl.gz.

Keeps the first line of every session id (a runner that was restarted can write a session twice), sorts by id so the file does not depend on the
order the sessions finished in, and writes with a fixed gzip header (mtime 0) so the same input gives the same bytes.

    python3 finalize_logs.py <run dir> [--keep-plain]
"""
import gzip
import json
import sys
from pathlib import Path


def finalize(run: Path, keep_plain: bool = False) -> dict:
    out = {}
    for kind in ("seek", "start", "abr"):
        src = run / f"sessions-{kind}.jsonl"
        if not src.exists():
            continue
        seen: dict[str, str] = {}
        lines = 0
        for line in src.read_text().splitlines():
            if not line.strip():
                continue
            lines += 1
            seen.setdefault(json.loads(line)["id"], line)
        body = "".join(seen[k] + "\n" for k in sorted(seen)).encode()
        with open(run / f"sessions-{kind}.jsonl.gz", "wb") as f:
            with gzip.GzipFile(fileobj=f, mode="wb", mtime=0, compresslevel=9) as g:
                g.write(body)
        out[kind] = {"lines": lines, "unique": len(seen), "duplicatesDropped": lines - len(seen), "gzBytes": (run / f"sessions-{kind}.jsonl.gz").stat().st_size}
        if not keep_plain:
            src.unlink()
    return out


if __name__ == "__main__":
    print(json.dumps(finalize(Path(sys.argv[1]), "--keep-plain" in sys.argv), indent=1))
