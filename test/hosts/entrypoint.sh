#!/bin/sh
# Disposable SSH host: `free` has passwordless sudo, `pass` needs a password.
set -eu

add_user() {
  if command -v useradd >/dev/null; then useradd -m -o -u "$2" -s /bin/sh "$1"; else adduser -D -u "$2" -s /bin/sh "$1"; fi
  echo "$1:secret-pw" | chpasswd 2>/dev/null
}
# `free` gets the uid that runs the tests, so both sides can use the shared directory.
add_user free "$OPSH_UID"
add_user pass "$((OPSH_UID + 1))"
# RHEL ships it with mode 0000, which root reads only with CAP_DAC_OVERRIDE. The
# AppArmor profile that Ubuntu applies to PAM's unix_chkpwd, also in containers,
# denies that, and then sudo fails.
chmod u+r /etc/shadow
mkdir -p /etc/sudoers.d /run/sshd
echo 'free ALL=(ALL) NOPASSWD: ALL' >/etc/sudoers.d/opsh
echo 'pass ALL=(ALL) ALL' >>/etc/sudoers.d/opsh
chmod 0440 /etc/sudoers.d/opsh
echo "$OPSH_PUBKEY" >/etc/ssh/opsh_keys

ssh-keygen -q -t ed25519 -N '' -f /etc/ssh/opsh_host_key
cat >/etc/ssh/opsh_sshd_config <<'EOF'
Port 2222
HostKey /etc/ssh/opsh_host_key
AuthorizedKeysFile /etc/ssh/opsh_keys
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin no
StrictModes no
MaxStartups 100
MaxSessions 100
Subsystem sftp internal-sftp
EOF
exec /usr/sbin/sshd -D -e -f /etc/ssh/opsh_sshd_config
