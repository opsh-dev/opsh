# Docker OpenSSH fixture

The Vitest integration suite can start real `sshd` processes directly without Docker. This directory provides an equivalent container fixture for environments where containers are preferred.

## Quick start

```bash
cd test/integration/docker
ssh-keygen -q -t ed25519 -N '' -f /tmp/opsh-test-key
export OPSH_TEST_PUBKEY="$(cat /tmp/opsh-test-key.pub)"
docker compose up -d --build
```

Write a `known_hosts` file for the mapped ports:

```bash
mkdir -p /tmp/opsh-docker-known
ssh-keyscan -p 2222 127.0.0.1 > /tmp/opsh-docker-known/known_hosts
ssh-keyscan -p 2222 127.0.0.1 | sed 's/^\[127.0.0.1\]:2222/[target]:2222/' >> /tmp/opsh-docker-known/known_hosts
ssh-keyscan -p 2223 127.0.0.1 >> /tmp/opsh-docker-known/known_hosts
```

Verify the target and run the optional Docker-backed checks from the repository root:

```bash
ssh -p 2222 -i /tmp/opsh-test-key opsh@127.0.0.1 'hostname'

OPSH_TEST_DOCKER=1 \
OPSH_TEST_KEY=/tmp/opsh-test-key \
OPSH_TEST_KNOWN_HOSTS=/tmp/opsh-docker-known/known_hosts \
npx vitest run test/integration/docker.test.ts
```

Stop the fixture when finished:

```bash
docker compose down -v
```

## Services

| Service | Address | User | Purpose |
| --- | --- | --- | --- |
| `target` | `127.0.0.1:2222` | `opsh` | Command and SFTP target |
| `jump` | `127.0.0.1:2223` | `opsh` | Jump host with TCP forwarding enabled |

The fixture deliberately does not publish a password. It writes only the public key in `OPSH_TEST_PUBKEY` to `authorized_keys`.
