## `/opt/projects/driftqi/README.md`

````markdown
# DriftQI — MVP QR Payments

Servicio **MVP** para generación y verificación de cobros con **QR**, listo para correr en **Docker Swarm** detrás de **Traefik**.  
Diseñado para el **camino de menor resistencia**: un solo servicio Node.js (API + páginas demo), **Redis** para estado, **webhook** con firma HMAC y **modo BNB simulado** (conmutar a real colocando credenciales).

**Dominio**: `https://driftqi.kurukin.com`  
**Stack**: Portainer + Swarm + Traefik (redes externas `traefik_public` y `general_network`)

---

## TL;DR (Quickstart)

1. **Preflight** (valida DNS, redes y puertos 80/443 con Traefik):
   ```bash
   /opt/projects/driftqi/tools/preflight.sh driftqi.kurukin.com
````

Debe terminar en ✅.

2. **Despliegue/actualización del Stack**:

   ```bash
   docker stack deploy -c /opt/projects/driftqi/deploy/stack.yml driftqi
   docker service logs -f driftqi_driftqi-api
   ```

3. **Healthcheck**:

   ```bash
   curl -s https://driftqi.kurukin.com/health | jq
   ```

   Debe mostrar `"hasWebhookSecret": true` y `"redis.ping": "PONG"`.

4. **Páginas demo** (estáticas):

   * Local (stub): `https://driftqi.kurukin.com/qr-local.html`
   * BNB (simulado): `https://driftqi.kurukin.com/qr-bnb.html`

5. **Crear QR (local)**:

   ```bash
   curl -s -X POST https://driftqi.kurukin.com/qr \
     -H "Content-Type: application/json" \
     -d '{"amount": 120, "currency": "BOB", "singleUse": true, "gloss": "Demo"}' | jq
   ```

6. **Webhook simulado (marcar como pagado)**

   > Usa **el mismo `WEBHOOK_SECRET`** que está en el stack (MVP: definido en `deploy/stack.yml`):

   ```bash
   export QRID=<ID_DEVUELTO_POR_/qr>
   export WEBHOOK_SECRET='S3cret0Dr1ftq1P4r4l0sqrd3lbnb'
   PAYLOAD=$(cat <<EOF
   { "QrId": "$QRID", "VoucherId": "VOUCHER-CLI", "Amount": "120.00", "Currency": "BOB", "TransactionDateTime": "2025-11-11 12:34:56" }
   EOF
   )
   TS="$(date +%s)"
   SIG="$(printf "%s.%s" "$TS" "$PAYLOAD" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -hex | awk '{print $2}')"
   curl -s -X POST https://driftqi.kurukin.com/webhooks/bnb \
     -H "Content-Type: application/json" -H "X-BNB-Timestamp: $TS" -H "X-BNB-Signature: $SIG" \
     -d "$PAYLOAD" | jq
   ```

7. **Consultar estado**:

   ```bash
   curl -s https://driftqi.kurukin.com/qr/$QRID/status | jq
   ```

---

## Arquitectura

* **driftqi-api** (Node 20-alpine): API + páginas demo
* **driftqi-redis** (Redis 7-alpine): estado y conciliación
* **Traefik**: TLS/HTTP → contenedor (puerto interno 4000)
* **Redes**: `traefik_public` y `general_network` (externas existentes)

### Flujo básico (LOCAL)

1. `POST /qr` → crea registro en Redis (`qr:<id>`) con estado `PENDING`
2. QR visible en `<img src="/qr/<id>/image">`
3. Webhook firma HMAC → `POST /webhooks/bnb` (marca `PAID`)
4. `GET /qr/<id>/status` → refleja estado (`PENDING/PAID`)

### Flujo BNB (SIMULATE por defecto)

* `POST /bnb/qr` → genera QR simulado (`bnbqr:<id>`)
* `GET /bnb/qr/:id/status` → alterna estado simulado (hash)
* `/bnb/qr/:id/image` → usa `imageBase64` si viene; si no, renderiza QR con payload

---

## Despliegue

### Portainer

* **Stacks → driftqi → Editor**
* Pega/actualiza `deploy/stack.yml`
* Verifica variables de entorno (ver tabla abajo)
* **Deploy/Update**

### CLI

```bash
docker stack deploy -c /opt/projects/driftqi/deploy/stack.yml driftqi
docker service logs -f driftqi_driftqi-api
```

**Health**: `GET /health` debe mostrar:

```json
{
  "ok": true,
  "hasWebhookSecret": true,
  "redis": { "ping": "PONG" },
  "bnb": { "simulate": true, "configured": false }
}
```

---

## Variables de entorno (Stack)

| Variable                                  | Descripción                              | Ejemplo / Valor                |
| ----------------------------------------- | ---------------------------------------- | ------------------------------ |
| `NODE_ENV`                                | Modo Node                                | `production`                   |
| `PORT`                                    | Puerto interno app                       | `4000`                         |
| `TIMEZONE`                                | Zona horaria                             | `America/La_Paz`               |
| `WEBHOOK_SECRET`                          | **Secreto HMAC** para verificar webhooks | `S3cret0...`                   |
| `REDIS_URL`                               | Conn a Redis                             | `redis://driftqi-redis:6379/0` |
| `QR_TTL_SEC`                              | TTL de QRs locales                       | `604800` (7 días)              |
| `BNB_QR_TTL_SEC`                          | TTL de QRs BNB                           | `604800`                       |
| `BNB_SIMULATE`                            | Simulación BNB                           | `true` (prod: `false`)         |
| `BNB_INSECURE`                            | TLS inseguro (solo dev)                  | `false`                        |
| `BNB_BASE_URL`                            | Base URL BNB                             | `https://...`                  |
| `BNB_CLIENT_ID` / `BNB_CLIENT_SECRET`     | Credenciales app                         | `...`                          |
| `BNB_ACCOUNT_ID` / `BNB_AUTHORIZATION_ID` | IDs BNB                                  | `...`                          |
| `BNB_ROUTE_TOKEN`                         | Ruta token                               | `/Security/Token`              |
| `BNB_ROUTE_QR_CREATE`                     | Crear QR                                 | `/Payments/QR/Create`          |
| `BNB_ROUTE_QR_STATUS`                     | Status QR                                | `/Payments/QR/Status`          |

> **MVP**: `WEBHOOK_SECRET` está **en claro** en el `stack.yml` para evitar fricción. Próximo paso: mover a **Swarm Secret**.

---

## Endpoints (API)

### Salud

* `GET /health` → estado de app y Redis

### QR (LOCAL)

* `POST /qr`
  Body:

  ```json
  { "amount": 120, "currency": "BOB", "singleUse": true, "gloss": "Texto opcional", "expirationDate": null }
  ```

  Respuesta: `{ ok, qr, exampleWebhook }`

* `GET /qr/:id/status` → `{ ok, qr: { id, status, voucherId, amount, currency, updatedAt } }`

* `GET /qr/:id/image` → **PNG** (para `<img>`)

### Webhook

* `POST /webhooks/bnb`
  Headers:

  * `Content-Type: application/json`
  * `X-BNB-Signature`: HMAC-SHA256
  * `X-BNB-Timestamp` *(opcional)*
    Cuerpo (ejemplo):

  ```json
  {
    "QrId": "qr_xxx",
    "VoucherId": "VOUCHER-123",
    "Amount": "120.00",
    "Currency": "BOB",
    "TransactionDateTime": "2025-11-11 12:34:56"
  }
  ```

  **Firma**:

  * Base: `"<timestamp>.<rawBody>"` si hay `X-BNB-Timestamp`, si no solo `"<rawBody>"`
  * `hex( HMAC_SHA256(base, WEBHOOK_SECRET) )`

### BNB (SIMULATE por defecto)

* `POST /bnb/qr` → crea QR BNB (simulado) y guarda en Redis `bnbqr:<id>`
* `GET /bnb/qr/:id/status` → consulta/actualiza estado simulado
* `GET /bnb/qr/:id/image` → PNG (desde `imageBase64` o renderizado)

---

## Páginas demo (estáticas)

* **LOCAL**: `/qr-local.html`

  * Crea QR y muestra la imagen (`/qr/:id/image`) con **polling** a `/qr/:id/status`.
* **BNB (simulate)**: `/qr-bnb.html`

  * Idem, contra los endpoints `/bnb/*`.

> Estas páginas viven en `/public` y se sirven directo desde el contenedor.
> Para integrarlas en **tu website**, simplemente:
>
> * Llama `POST /qr` o `POST /bnb/qr` (desde tu backend o FE).
> * Renderiza `<img src="https://driftqi.kurukin.com/qr/<id>/image">` o `/bnb/qr/<id>/image`.
> * Haz polling a `/qr/<id>/status` o `/bnb/qr/<id>/status`.

---

## Troubleshooting

* **`WEBHOOK_SECRET no configurado`**
  Asegúrate de que el servicio tenga la variable (MVP: en `deploy/stack.yml`).
* **`invalid_signature`**
  Estás firmando otro payload o con un secreto distinto. No modifiques el JSON entre firmar y enviar.
* **`entity.parse.failed`**
  El cuerpo no es JSON válido (ojo con comillas o pegados). Usa el heredoc del quickstart.
* **404 en `/qr/...`**
  Revisa `docker service logs -f driftqi_driftqi-api` y que el servicio esté up.
* **No carga `/qr-local.html`**
  Asegúrate que se haya redeployado tras agregar `/public` (fuerza `docker service update --force ...`).

---

## Seguridad (MVP)

* HTTPS terminado en Traefik.
* Webhook con **HMAC** simple (clave compartida).
* CORS abierto (para facilidad de demos). En producción, restringir orígenes.
* Redis sin exposición pública (solo overlay `general_network`).

---

## Próximos pasos

* Conectar **BNB real**: `BNB_SIMULATE=false` + completar rutas/credenciales.
* Añadir **catálogo de errores** y manejo de reintentos/idempotencia avanzada.
* Mover `WEBHOOK_SECRET` a **Swarm Secret**.
* (Opcional) Persistencia Redis (AOF o volumen).
* (Opcional) Bucket MinIO para almacenar PNG/Base64 si el banco devuelve imágenes pesadas.

---

## Comandos útiles

```bash
# Ver servicio
docker service ls | grep driftqi
docker service ps driftqi_driftqi-api

# Logs
docker service logs -f driftqi_driftqi-api

# Forzar redeploy
docker service update --force driftqi_driftqi-api

# Eliminar stack
docker stack rm driftqi
```

---

## Estructura del proyecto

```
/opt/projects/driftqi
├─ deploy/
│  └─ stack.yml
├─ public/
│  ├─ qr-local.html
│  └─ qr-bnb.html
├─ src/
│  ├─ bnb/
│  │  └─ client.js
│  └─ server.js
├─ tools/
│  └─ preflight.sh
├─ package.json
└─ README.md
```

---

## Licencia

MIT © 2025 Javier Quiroz

````

---