# Open Factura en Kubernetes

Chart de Helm genérico para ejecutar Open Factura con la imagen que construye el
[`Dockerfile`](../../../Dockerfile) de la raíz. Despliega un Deployment, un Service y un PVC para el
estado de D1. El Ingress y la NetworkPolicy son opcionales y están apagados por defecto.

El Worker corre con `wrangler dev --local`: no necesita cuenta de Cloudflare.

## 1. Construir y publicar la imagen

Upstream no publica imágenes. Constrúyala desde la raíz del repositorio y súbala a su registro:

```bash
docker build -t registro.ejemplo.com/openfactura:0.3.0 .
docker push registro.ejemplo.com/openfactura:0.3.0
```

Use el tag que quiera; el chart usa `appVersion` (0.3.0) si `image.tag` está vacío.

## 2. Secretos

El chart necesita tres secretos:

| Clave                | Qué es                                                                      |
| -------------------- | --------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET` | Firma de sesiones. `openssl rand -base64 32`                                |
| `CRED_KEK_V1`        | Llave maestra AES-256 de las credenciales del MH. `openssl rand -base64 32` |
| `ADMIN_TOKEN`        | Credencial del operador (32+ caracteres). `openssl rand -base64 48`         |

**Guarde una copia de `CRED_KEK_V1` fuera del clúster.** Si se pierde, las credenciales del MH ya
guardadas no se pueden recuperar y cada emisor tendrá que cargarlas otra vez.

Cree un Secret con esas claves (recomendado) y úselo con `secrets.existingSecret`:

```bash
kubectl create namespace openfactura
kubectl -n openfactura create secret generic openfactura-secrets \
  --from-literal=BETTER_AUTH_SECRET='...' \
  --from-literal=CRED_KEK_V1='...' \
  --from-literal=ADMIN_TOKEN='...'
```

Sin `secrets.existingSecret`, el chart crea el Secret con `secrets.betterAuthSecret`,
`secrets.credKekV1` y `secrets.adminToken`. No guarde esos valores en el repositorio. Si el contenedor
arranca sin ellos, se detiene con un mensaje que dice qué falta.

## 3. Instalar

```bash
helm install openfactura deploy/helm/openfactura \
  --namespace openfactura \
  --set image.repository=registro.ejemplo.com/openfactura \
  --set appUrl=https://facturas.ejemplo.com \
  --set secrets.existingSecret=openfactura-secrets
```

`appUrl` (APP_URL) debe ser la URL pública por la que se llega a la API: el servidor la usa en sus
enlaces, cookies y orígenes de confianza.

Con Ingress y TLS, use un archivo de valores:

```yaml
# mis-valores.yaml
image:
  repository: registro.ejemplo.com/openfactura
appUrl: https://facturas.ejemplo.com
secrets:
  existingSecret: openfactura-secrets
ingress:
  enabled: true
  className: nginx
  host: facturas.ejemplo.com
  tls:
    - secretName: facturas-tls
      hosts:
        - facturas.ejemplo.com
```

```bash
helm install openfactura deploy/helm/openfactura -n openfactura -f mis-valores.yaml
kubectl -n openfactura rollout status deploy/openfactura
```

La primera arrancada aplica las migraciones de D1 y suele tardar menos de un minuto. La sonda de
arranque espera hasta 5 minutos antes de dar el pod por fallido.

## 4. Comprobar y primer uso

```bash
kubectl -n openfactura port-forward svc/openfactura 8788:8788 &
curl -s http://localhost:8788/api/health    # {"ok":true}
```

El primer uso (crear la organización, cargar el emisor y probar la conexión con el MH) es el mismo
que en [`docs/self-hosting.md`](../../../docs/self-hosting.md), desde el paso 4.

## Ambientes del MH

El servidor elige la URL del MH según el ambiente de cada emisor: `00` para pruebas
(`apitest.dtes.mh.gob.sv`) y `01` para producción (`api.dtes.mh.gob.sv`). Sin `MH_BASE_URL` la imagen
no fija ninguna: `MH_BASE_URL` sólo sirve para apuntar a un simulador o a otro host de pruebas.

Para probar sin Hacienda, active el simulador del MH (sólo ambiente `00`, con las credenciales que
genera `POST /api/v1/emisor/credenciales-prueba`):

```yaml
extraEnv:
  - name: MH_SIMULADO
    value: "1"
```

## Valores principales

| Clave                       | Por defecto             | Descripción                                                            |
| --------------------------- | ----------------------- | ---------------------------------------------------------------------- |
| `image.repository`          | `openfactura`           | Imagen construida y publicada por usted                                |
| `image.tag`                 | `appVersion`            | Tag de la imagen                                                       |
| `appUrl`                    | `http://localhost:8788` | URL pública (APP_URL)                                                  |
| `extraEnv`                  | `[]`                    | Variables extra del Worker, p. ej. `MH_SIMULADO` o `MH_BASE_URL`       |
| `secrets.existingSecret`    | `""`                    | Secret existente con las tres claves; si se indica, no se crea ninguno |
| `ingress.enabled`           | `false`                 | Crea un Ingress (requiere `ingress.host`)                              |
| `ingress.className`         | `""`                    | Clase de Ingress (p. ej. `nginx`)                                      |
| `ingress.tls`               | `[]`                    | TLS del Ingress, en el formato de Kubernetes                           |
| `persistence.enabled`       | `true`                  | PVC para el estado de D1 en `/data/state`                              |
| `persistence.existingClaim` | `""`                    | Usa un PVC existente                                                   |
| `persistence.size`          | `2Gi`                   | Tamaño del PVC                                                         |
| `networkPolicy.enabled`     | `false`                 | Restringe la entrada al puerto 8788                                    |
| `networkPolicy.ingressFrom` | `[]`                    | Orígenes permitidos (entradas `from`); vacío = cualquiera              |
| `resources`                 | 100m CPU, 384Mi a 768Mi | Recursos del contenedor                                                |

Lista completa, con comentarios: [`values.yaml`](values.yaml).

## Límites

- **Una sola réplica.** D1 es un archivo SQLite en el PVC; la estrategia es `Recreate`. No lo escale
  horizontalmente.
- **Sin copias de seguridad.** El chart no incluye copias. Respalde el volumen de `/data/state`.
- **Sin persistencia** (`persistence.enabled=false`): el estado se pierde al reiniciar el pod.
- La salida de red no se restringe: el Worker llama al MH. `networkPolicy` sólo restringe la entrada.

## Seguridad del contenedor

- Ejecuta como usuario no root (UID 1000), sin privilegios y sin capacidades de Linux.
- El pod no monta el token de ServiceAccount.
- Los secretos se escriben en `server/.dev.vars` dentro del contenedor al arrancar, y no se registran.
