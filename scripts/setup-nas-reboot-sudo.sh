#!/usr/bin/env bash
# Install passwordless shutdown for touchscreen-home NAS reboot (run on the NAS as root).
set -euo pipefail
USER_NAME="${1:-operator}"
RULE_FILE="/etc/sudoers.d/touchscreen-home-reboot"
cat >"$RULE_FILE" <<EOF
# Allow ${USER_NAME} to reboot the NAS from touchscreen-home Health page.
${USER_NAME} ALL=(ALL) NOPASSWD: /sbin/shutdown
EOF
chmod 440 "$RULE_FILE"
visudo -cf "$RULE_FILE"
echo "Installed ${RULE_FILE} for ${USER_NAME}"
