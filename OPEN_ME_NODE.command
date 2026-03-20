#!/bin/bash
cd "$(dirname "$0")"
echo "Starting G.One Energy Blast server..."
echo "Chrome will open automatically. Allow camera when prompted."
echo ""
echo "Press Ctrl+C to stop the server."
echo ""

# Start server and open browser (npx serve uses port 3000 by default)
npx -y serve . -p 8080 &
sleep 3
open "http://localhost:8080"

wait
