#!/bin/sh
set -eu

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
RUNTIME_DIR="${PPT_RUNTIME_DIR:-"$ROOT_DIR/.ppt-runtime"}"
PYTHON_BIN="${PYTHON_BIN:-$(command -v python3)}"
REQUIREMENTS="$ROOT_DIR/scripts/ppt-runtime-requirements.txt"

case "$RUNTIME_DIR" in
  /*) ;;
  *) RUNTIME_DIR="$ROOT_DIR/$RUNTIME_DIR" ;;
esac

VENV_DIR="$RUNTIME_DIR/venv"
PYCACHE_DIR="$RUNTIME_DIR/pycache"

mkdir -p "$RUNTIME_DIR" "$PYCACHE_DIR"

if [ ! -x "$VENV_DIR/bin/python" ]; then
  "$PYTHON_BIN" -m venv "$VENV_DIR"
fi

"$VENV_DIR/bin/python" -m pip install --upgrade pip
"$VENV_DIR/bin/python" -m pip install -r "$REQUIREMENTS"

PYTHONPYCACHEPREFIX="$PYCACHE_DIR" "$VENV_DIR/bin/python" - <<'PY'
import json
import sys

import PIL
import pptx

print(json.dumps({
    "python": sys.version.split()[0],
    "pillow": getattr(PIL, "__version__", None),
    "python_pptx": getattr(pptx, "__version__", None),
}, ensure_ascii=True))
PY

echo "PPT runtime is ready."
echo "Runtime: $RUNTIME_DIR"
echo "Python: $VENV_DIR/bin/python"
echo "Pycache: $PYCACHE_DIR"
echo "Restart the service with: npm run service:restart"
