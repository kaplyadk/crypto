#!/bin/bash
cd "$(dirname "$0")"
echo "Deploying to crypto-chat-app.surge.sh..."
surge . crypto-chat-app.surge.sh
