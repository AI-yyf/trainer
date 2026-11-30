from __future__ import annotations

import argparse
import sys
from pathlib import Path

import uvicorn

from app.main import create_app


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the Trainer FastAPI sidecar.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--reload", action="store_true")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> None:
    argv = list(sys.argv[1:] if argv is None else argv)
    if "--standalone" in argv:
        # The study sidecar without an editor (see app.standalone): everything
        # after the flag is that mode's own command line. Imported here, lazily,
        # so the packaged binary carries it too.
        from app.standalone import main as standalone_main

        raise SystemExit(standalone_main(argv[argv.index("--standalone") + 1 :]))
    args = parse_args(argv)
    server_root = Path(__file__).resolve().parent
    if args.reload:
        uvicorn.run(
            "app.main:create_app",
            factory=True,
            host=args.host,
            port=args.port,
            log_level="info",
            reload=True,
            reload_dirs=[str(server_root)],
        )
        return
    uvicorn.run(create_app(), host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
