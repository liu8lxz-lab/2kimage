#!/bin/sh
set -eu

LABEL="com.image2.local-tool"
UID_VALUE="$(id -u)"

launchctl kickstart -k "gui/$UID_VALUE/$LABEL"
echo "Restarted $LABEL"
