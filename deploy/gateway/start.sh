#!/bin/sh
set -eu
resolver=$(awk '/^nameserver / {print $2; exit}' /etc/resolv.conf)
test -n "$resolver"
sed "s/__DNS_SERVER__/$resolver/" /app/nginx.conf >/tmp/lastcall-nginx.conf
exec nginx -c /tmp/lastcall-nginx.conf -g 'daemon off;'
