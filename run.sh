#!/usr/bin/env bash
# VoltGuard AI™ Execution Script

PYTHON_BIN="/Library/Frameworks/Python.framework/Versions/3.11/bin/python3"
if [ ! -f "$PYTHON_BIN" ]; then
    PYTHON_BIN="python3"
fi

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="$PROJECT_DIR/src:$PYTHONPATH"

echo "=========================================================="
echo "⚡ Running VoltGuard AI™ Energy Intelligence & Cloud Sync"
echo "=========================================================="
"$PYTHON_BIN" "$PROJECT_DIR/src/ai_energy_predictor.py"
"$PYTHON_BIN" "$PROJECT_DIR/src/firestore_sync.py"
