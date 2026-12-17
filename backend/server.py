"""Frozen entry point for the bundled backend sidecar."""
import os
import sys

# When built with --noconsole, stdout/stderr are None; give logging a sink.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w")

import uvicorn

from app import app

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="warning")
