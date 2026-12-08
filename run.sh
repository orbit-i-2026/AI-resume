#!/usr/bin/env sh
# Run CareerPilot AI locally. Options: --lite, --docker, --demo, --install, --api-port N, --web-port N
exec python3 "$(dirname "$0")/scripts/run.py" "$@"
