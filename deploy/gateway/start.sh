#!/bin/sh
set -eu
resolver=$(awk '/^nameserver / {print $2; exit}' /etc/resolv.conf)
test -n "$resolver"
sed -e "s/__DNS_SERVER__/$resolver/" -e "s/__UPSTREAM_SUFFIX__/${UPSTREAM_SUFFIX:-}/g" /app/nginx.conf >/tmp/lastcall-nginx.conf
exec nginx -c /tmp/lastcall-nginx.conf -g 'daemon off;'
