#!/bin/sh
# uHTTPd checks S_IROTH even when it runs as root. Limit changes to public
# paths in this build, since /www also belongs to LuCI and local CGI tools.
# SSH deploy passes the still-staged entry point for the final rename.
set -eu
web=$1
index=${3:-$2/index.html}

set_web_modes() (
    [ -d "$2" ] && [ ! -L "$2" ] || exit 1
    for src in "$1"/*; do
        [ -e "$src" ] || continue
        case "$src" in
            "$web/93-f50-web"|"$web/web-permissions.sh") continue ;;
            "$web/index.html") dst=$index ;;
            *) dst=$2/${src##*/} ;;
        esac
        [ ! -L "$src" ] && [ ! -L "$dst" ] || exit 1
        if [ -d "$src" ]; then
            [ -d "$dst" ] || exit 1
            chmod 0755 "$dst"
            set_web_modes "$src" "$dst"
        else
            [ -f "$src" ] && [ -f "$dst" ] || exit 1
            chmod 0644 "$dst"
        fi
    done
)

set_web_modes "$web" "$2"
