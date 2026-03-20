#!/bin/bash
# Chrome blocks camera on file:// — run this to serve the app locally
echo "Starting server at http://localhost:8080"
echo "Open that URL in Chrome and allow camera access."
python3 -m http.server 8080
