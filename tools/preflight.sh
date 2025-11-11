#!/bin/sh
# Preflight DriftQI (POSIX sh) — valida DNS, redes de Swarm, Traefik y posibles colisiones de host.
# Uso: ./preflight.sh [dominio]
# Ej.: ./preflight.sh driftqi.kurukin.com

set -eu

DOMAIN="${1:-driftqi.kurukin.com}"
REQUIRED_NETWORKS="traefik_public general_network"
REQUIRED_PORTS="80 443"

pass() { echo "✔ $*"; }
fail() { echo "✘ $*" >&2; exit 1; }
warn() { echo "⚠ $*" >&2; }

echo "== DriftQI Preflight =="
echo "Dominio objetivo: $DOMAIN"
echo

# 1) DNS del dominio → IP
DNS_IP=""
if command -v getent >/dev/null 2>&1; then
  DNS_IP="$(getent hosts "$DOMAIN" 2>/dev/null | awk '{print $1; exit}' || true)"
fi
if [ -z "$DNS_IP" ] && command -v dig >/dev/null 2>&1; then
  DNS_IP="$(dig +short "$DOMAIN" | head -n1 || true)"
fi
if [ -n "$DNS_IP" ]; then
  pass "DNS resuelve $DOMAIN → $DNS_IP"
else
  fail "DNS NO resuelve $DOMAIN. Configura el registro A/AAAA al servidor."
fi

# 2) IP pública del servidor (mejor esfuerzo)
SERVER_IP="$(curl -fsS https://ifconfig.me 2>/dev/null || true)"
if [ -n "$SERVER_IP" ]; then
  echo "IP pública detectada: $SERVER_IP"
  if [ "$DNS_IP" = "$SERVER_IP" ]; then
    pass "El dominio apunta a esta máquina."
  else
    warn "El dominio NO apunta a esta IP pública. Traefik podría no recibir tráfico externo."
  fi
else
  warn "No pude obtener IP pública (sin internet o firewall). Continuamos."
fi
echo

# 3) Redes externas necesarias en Swarm
for net in $REQUIRED_NETWORKS; do
  if docker network inspect "$net" >/dev/null 2>&1; then
    pass "Red '$net' existe (external)."
  else
    echo "Sugerencia: docker network create --driver=overlay --attachable $net"
    fail "Red '$net' NO existe. Crea la red antes del deploy."
  fi
done
echo

# 4) Puertos 80 y 443 deben estar en uso por Traefik (DriftQI no publica puertos del host)
for p in $REQUIRED_PORTS; do
  if ss -ltn 2>/dev/null | grep -E "LISTEN .*[:.]$p[[:space:]]" >/dev/null; then
    pass "Puerto $p escucha en el host (esperado: Traefik)."
  else
    fail "Puerto $p NO está escuchando. Revisa el stack de Traefik."
  fi
done

# 5) Prueba HTTP local a Traefik con Host header
CODE80="$(curl -sI -H "Host: $DOMAIN" --max-time 3 http://127.0.0.1 2>/dev/null | awk 'NR==1{print $2}' || true)"
if [ -n "$CODE80" ]; then
  pass "HTTP(80) respondió código $CODE80 (ok si redirige a HTTPS)."
else
  warn "HTTP(80) no respondió localmente para Host $DOMAIN (puede ser normal si fuerzas sólo HTTPS)."
fi

# 6) Prueba HTTPS local a Traefik con Host header
CODE443="$(curl -skI -H "Host: $DOMAIN" --max-time 5 https://127.0.0.1 2>/dev/null | awk 'NR==1{print $2}' || true)"
if [ -n "$CODE443" ]; then
  pass "HTTPS(443) respondió código $CODE443 (Traefik activo)."
else
  fail "HTTPS(443) no respondió. Traefik podría no estar exponiendo websecure."
fi
echo

# 7) ¿Algún servicio ya usa este Host en Traefik?
collision_service=""
for sid in $(docker service ls -q); do
  lbl="$(docker service inspect --format '{{json .Spec.Labels}}' "$sid" 2>/dev/null || true)"
  echo "$lbl" | grep -q "$DOMAIN" && collision_service="$(docker service inspect --format '{{.Spec.Name}}' "$sid")" && break || true
done
if [ -n "$collision_service" ]; then
  warn "Ya existe un servicio con labels que mencionan '$DOMAIN': $collision_service"
  warn "Si fue intencional, perfecto; si no, podría haber colisión de router en Traefik."
else
  pass "No se detectaron labels de Traefik con Host '$DOMAIN' en servicios existentes."
fi

# 8) Probe externo a /health (puede fallar si aún no hay router para este host)
EXT_CODE="$(curl -skI --max-time 5 "https://$DOMAIN/health" 2>/dev/null | awk 'NR==1{print $2}' || true)"
if [ -z "$EXT_CODE" ]; then
  pass "No hay /health aún (esperado antes del deploy)."
else
  case "$EXT_CODE" in
    404|502|503) pass "El host respondió $EXT_CODE en /health (ok, sin servicio aún)." ;;
    200) warn "El host ya responde 200 en /health. ¿Existe un servicio previo con este host?" ;;
    *)  warn "El host respondió código $EXT_CODE en /health." ;;
  esac
fi

echo
echo "Preflight completado. ✅"
echo "Notas:"
echo "- DriftQI NO publicará puertos del host; Traefik maneja 80/443."
echo "- Múltiples servicios pueden usar el mismo puerto interno (p.ej. 4000) sin conflicto."
