#!/bin/bash
cd "$(dirname "$0")/.."
echo "═══════════════════════════════════════"
echo "  Ra.One 3D — Energy Blast"
echo "═══════════════════════════════════════"
echo ""
echo "Starting server... Chrome will open automatically."
echo "Press Ctrl+C to stop."
echo ""

python3 -m http.server 8080 &
sleep 2
open "http://localhost:8080/raone-3d/"
wait
