#!/usr/bin/env bash

# Resolve the absolute path to the project root
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "$SCRIPT_DIR")"

ENV_FILE="$PROJECT_ROOT/.env"
ENV_EXAMPLE="$PROJECT_ROOT/.env.example"

# 1. Ensure the .env file exists
if [ ! -f "$ENV_FILE" ]; then
    echo "⚠️  No .env file found in project root."
    if [ -f "$ENV_EXAMPLE" ]; then
        echo "Creating .env from .env.example..."
        cp "$ENV_EXAMPLE" "$ENV_FILE"
        echo "✅  .env created. Please update it with your TorBox API key and Server IP before deploying."
    else
        echo "❌  Error: .env.example is missing. Cannot bootstrap environment."
        exit 1
    fi
fi

# 2. Export the variables (ignoring comments)
echo "Loading SwormHarbor environment variables..."
set -a
source "$ENV_FILE"
set +a

echo "✅  Environment loaded. (SWORMHARBOR_PUBLIC_URL: $SWORMHARBOR_PUBLIC_URL)"