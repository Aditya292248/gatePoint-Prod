#!/bin/sh
# Staging's password gate. With GATEPOINT_SITE_PASSWORD set (a Fly secret on the staging web app), nginx asks for
# user `staging` and that password before it serves the web UI or /v1. The endpoints MCP clients and health checks
# call (/mcp, the OAuth endpoints, /readyz, /llms.txt) say `auth_basic off` in nginx.conf.template: they have
# their own auth or none to protect. Unset, as in production and compose, this script does nothing.
#
# The nginx image's entrypoint runs it after rendering the templates (20-envsubst-on-templates.sh).
set -eu

if [ -z "${GATEPOINT_SITE_PASSWORD:-}" ]; then
  exit 0
fi

case "$GATEPOINT_SITE_PASSWORD" in
  *[[:space:]:]*)
    echo "$0: GATEPOINT_SITE_PASSWORD must not contain spaces or ':'" >&2
    exit 1
    ;;
esac

umask 077
# {PLAIN}: nginx's plain-text scheme. The file never leaves the container.
printf 'staging:{PLAIN}%s\n' "$GATEPOINT_SITE_PASSWORD" > /etc/nginx/gatepoint-site.htpasswd
chown nginx /etc/nginx/gatepoint-site.htpasswd
umask 022
# http level, so it covers every location that doesn't turn it off.
cat > /etc/nginx/conf.d/00-gatepoint-site-password.conf <<'EOF'
auth_basic "Gatepoint staging";
auth_basic_user_file /etc/nginx/gatepoint-site.htpasswd;
EOF
echo "$0: the site asks for a password"
