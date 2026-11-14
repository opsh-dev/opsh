# Dockerized OpenSSH fixture

The Vitest integration suite starts real `sshd` processes directly (unprivileged, generated keys) so it works on bare Linux runners without Docker. This directory provides an equivalent container fixture for environments where containers are preferred.

## Quick start

```bash
cd test/integration/docker
ssh-keygen -q -t ed25519 -N '' -f /tmp/opsh-test-key
export OPSH_TEST_PUBKEY="$(cat /tmp/opsh-test-key.pub)"
docker compose up -d --build

# Verify out of band and write known_hosts for each mapped port.
mkdir -p /tmp/opsh-docker-known
ssh-keyscan -p 2222 127.0.0.1 >  /tmp/opsh-docker-known/known_hosts
ssh-keyscan -p 2222 127.0.0.1 | sed 's/^\[127.0.0.1\]:2222/[target]:2222/' >> /tmp/opsh-docker-known/known_hosts
ssh-keyscan -p 2223 127.0.0.1 >> /tmp/opsh-docker-known/known_hosts

ssh -p 2222 -i /tmp/opsh-test-key opsh@127.0.0.1 'hostname'

# Run the optional Docker-backed Vitest checks (from the repo root).
OPSH_TEST_DOCKER=1 \
OPSH_TEST_KEY=/tmp/opsh-test-key \
OPSH_TEST_KNOWN_HOSTS=/tmp/opsh-docker-known/known_hosts \
npx vitest run test/integration/docker.test.ts

docker compose down -v
```

Services:

- `target` — `127.0.0.1:2222`, user `opsh`.
- `jump` — `127.0.0.1:2223`, user `opsh`; TCP forwarding enabled for jump-host testing.

The fixture deliberately does not publish a password. Add a test key to the `OPSH_TEST_PUBKEY` environment variable; the entrypoint writes only that key into `authorized_keys`.
