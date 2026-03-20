#!/bin/bash
cd "$(dirname "$0")"
echo "Starting G.One Energy Blast server..."
echo "Chrome will open automatically. Allow camera when prompted."
echo ""
echo "Press Ctrl+C to stop the server."
echo ""

# Start server in background and open browser after short delay
python3 -m http.server 8080 &
sleep 2
open "http://localhost:8080"

# Bring server to foreground so we see output and Ctrl+C works
wait
