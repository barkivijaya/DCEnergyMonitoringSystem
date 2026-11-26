#!/usr/bin/env bash
# Quick launcher script for Substance Load Monitoring System

PYTHON_BIN="/Library/Frameworks/Python.framework/Versions/3.11/bin/python3"
if [ ! -f "$PYTHON_BIN" ]; then
    PYTHON_BIN="python3"
fi

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="$PROJECT_DIR/src:$PYTHONPATH"

echo "Using Python: $PYTHON_BIN"
"$PYTHON_BIN" "$PROJECT_DIR/src/pipeline.py" --output-dir "$PROJECT_DIR/output" --forecast-horizon 24 "$@"
