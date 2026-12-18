#!/bin/sh
# rpm runs this after Vantage's files are removed, with $1 set to how many
# copies are left: 0 when Vantage is uninstalled, 1 or more during an upgrade.
# The package lists only files, so rpm leaves the engine's folders behind;
# on uninstall they go too. Settings and cases live in each user's home and
# are not touched.
if [ "$1" = 0 ]; then
  rm -rf /usr/lib/Vantage
fi
exit 0
