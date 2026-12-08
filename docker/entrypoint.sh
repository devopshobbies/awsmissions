#!/bin/sh
set -e
IMAGE="localstack/localstack:3.8"

# Pull LocalStack once so the first mission launch is not spent downloading it.
if docker version >/dev/null 2>&1; then
  docker image inspect "$IMAGE" >/dev/null 2>&1 || { echo "Pulling $IMAGE (first run only)..."; docker pull "$IMAGE"; }
else
  echo "WARNING: cannot reach the Docker daemon. Mount /var/run/docker.sock (see docker-compose.yml)." >&2
fi

exec python -m webui.server "$@"
