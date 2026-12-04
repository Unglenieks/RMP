#!/usr/bin/env bash
# Only NPM (10.33.0.51) may reach the RMP container on port 3000. TRUST_PROXY=1 trusts
# X-Forwarded-For, so a direct client could fake its address and dodge the per-IP login limit.
# Docker publishes ports past the host firewall; the DOCKER-USER chain is where to filter them.
# Idempotent; run by rmp-firewall.service after docker.service (re)starts.
set -euo pipefail
NPM=${NPM_IP:-10.33.0.51}
for i in $(seq 1 30); do iptables -L DOCKER-USER -n >/dev/null 2>&1 && break; sleep 1; done
iptables -C DOCKER-USER -p tcp --dport 3000 -j DROP 2>/dev/null || iptables -I DOCKER-USER -p tcp --dport 3000 -j DROP
iptables -C DOCKER-USER -p tcp --dport 3000 -s "$NPM" -j RETURN 2>/dev/null || iptables -I DOCKER-USER -p tcp --dport 3000 -s "$NPM" -j RETURN
iptables -C DOCKER-USER -p tcp --dport 3000 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN 2>/dev/null \
  || iptables -I DOCKER-USER -p tcp --dport 3000 -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN
iptables -L DOCKER-USER -n --line-numbers | sed -n '1,8p'
