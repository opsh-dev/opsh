#!/bin/sh
set -eu

if [ -n "${OPSH_TEST_PUBKEY:-}" ]; then
  printf '%s\n' "$OPSH_TEST_PUBKEY" > /home/opsh/.ssh/authorized_keys
  chown opsh:opsh /home/opsh/.ssh/authorized_keys
  chmod 0600 /home/opsh/.ssh/authorized_keys
  chmod 0700 /home/opsh/.ssh
fi

ssh-keygen -A

cat > /etc/ssh/sshd_config <<'EOF'
Port 2222
ListenAddress 0.0.0.0
PermitRootLogin no
PasswordAuthentication no
KbdInteractiveAuthentication no
PubkeyAuthentication yes
AllowTcpForwarding yes
AllowAgentForwarding no
X11Forwarding no
UsePAM no
StrictModes no
Subsystem sftp internal-sftp
LogLevel VERBOSE
EOF

exec /usr/sbin/sshd -D -e -f /etc/ssh/sshd_config
