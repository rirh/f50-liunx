#!/bin/sh
# Synchronize the client-accounting guard on devices updated over SSH instead of by a rootfs update.
set -eu

conf=/usr/share/ucode/fw4.uc
guard="fs.access('/etc/f50d/client-traffic.json')"
[ -f "$conf" ] || { echo "fw4 configuration not found: $conf" >&2; exit 1; }
grep -Fq "$guard" "$conf" && exit 0

staged=$(mktemp "$conf.f50.XXXXXX")
trap 'rm -f "$staged"' EXIT
if ! awk -v guard="$guard" '
    /^[[:space:]]*resolve_offload_devices: function\(\) \{[[:space:]]*$/ {
        print
        print "\t\tif (" guard ")"
        print "\t\t\treturn [];"
        count++
        next
    }
    { print }
    END { if (count != 1) exit 1 }
' "$conf" > "$staged"; then
    echo "cannot locate fw4's offload device resolver: $conf" >&2
    exit 1
fi
chmod 0644 "$staged"
mv -f "$staged" "$conf"
