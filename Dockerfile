# AWSMissions web UI. It talks to the host's Docker daemon (to run LocalStack) through the mounted socket.
FROM docker:27-cli AS dockercli

FROM python:3.12-slim-bookworm
ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 AWSMISSIONS_DATA=/data AWSMISSIONS_SHELL_USER=player

RUN apt-get update \
 && apt-get install -y --no-install-recommends bash ca-certificates curl unzip zip jq nano less procps \
 && rm -rf /var/lib/apt/lists/*

# AWS CLI v2 (the missions were written against it); the zip name matches `uname -m` on x86_64 and aarch64.
RUN set -eux; curl -fsSL "https://awscli.amazonaws.com/awscli-exe-linux-$(uname -m).zip" -o /tmp/awscli.zip \
 && unzip -q /tmp/awscli.zip -d /tmp && /tmp/aws/install && rm -rf /tmp/aws /tmp/awscli.zip

COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker

# The browser terminal runs as this user. It is not in the docker group, so it cannot reach the socket.
RUN useradd -m -u 1000 -s /bin/bash player && mkdir -p /data

WORKDIR /app
COPY requirements.txt requirements-web.txt ./
RUN pip install -r requirements.txt -r requirements-web.txt
COPY . .
RUN chmod +x docker/entrypoint.sh

ENTRYPOINT ["/app/docker/entrypoint.sh"]
CMD ["--port", "8080"]
