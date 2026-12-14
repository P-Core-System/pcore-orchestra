#!/usr/bin/env python3
"""Deprecated compatibility wrapper for the Node Kiro V3 generator.

The installers no longer call Python. Use:
    node scripts/generate-kiro-agent-configs.js <kiro-home> [--source DIR] [--check]

This wrapper only keeps old manual invocations working; it forwards all
arguments to the tested Node generator.
"""

import subprocess
import sys
from pathlib import Path


def main() -> int:
    script = Path(__file__).resolve().with_name("generate-kiro-agent-configs.js")
    return subprocess.call(["node", str(script), *sys.argv[1:]])


if __name__ == "__main__":
    raise SystemExit(main())
