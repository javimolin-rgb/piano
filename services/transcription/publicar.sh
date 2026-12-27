#!/usr/bin/env bash
#
# Publica el servicio de transcripcion para poder usarlo desde la tableta.
#
#     ./publicar.sh                      (deduce la direccion del repositorio)
#     ./publicar.sh https://otra/sitio/  (o se la das tu)
#
# Levanta el servicio con una llave recien hecha, abre un tunel https hacia el,
# e imprime un enlace que deja la app configurada al abrirlo. No hay nada que
# teclear en la tableta.
#
# El tunel sale por la conexion de este ordenador, y eso es justo el motivo de
# usarlo: desde una IP de centro de datos YouTube devuelve 403 al descargar el
# audio. Desde casa, no.

set -euo pipefail

cd "$(dirname "$0")"

# Sin argumento, la direccion de la app se saca del repositorio: es
# github.io/<repo> para el duenno del remoto. Pedirsela al usuario cuando esta
# escrita a dos directorios de aqui es pedirle que copie algo que ya tenemos.
deducir_url() {
  local remoto
  remoto="$(git config --get remote.origin.url 2>/dev/null || true)"
  [[ -z "$remoto" ]] && return 1
  python3 - "$remoto" <<'PY'
import re, sys
m = re.search(r"github\.com[:/]+([^/]+)/([^/.]+)", sys.argv[1])
if not m:
    raise SystemExit(1)
print(f"https://{m.group(1).lower()}.github.io/{m.group(2)}/")
PY
}

APP_URL="${1:-}"
if [[ -z "$APP_URL" ]]; then
  APP_URL="$(deducir_url || true)"
fi
if [[ -z "$APP_URL" ]]; then
  echo "no he podido deducir donde esta publicada la app." >&2
  echo "uso: ./publicar.sh https://TUUSUARIO.github.io/piano/" >&2
  exit 2
fi
echo "app: $APP_URL"

# El origen es el esquema y el host, sin la ruta: es lo que manda el navegador
# en la cabecera Origin y lo que el servicio compara.
ORIGEN="$(python3 -c 'import sys,urllib.parse as u; p=u.urlparse(sys.argv[1]); print(f"{p.scheme}://{p.netloc}")' "$APP_URL")"

# Los mensajes de error llevan el comando entero, con su directorio: quien
# abre esto con un doble clic no tiene por que saber donde esta parado el
# interprete de ordenes ni que escribir despues.
AQUI="$(pwd)"
falta() {
  echo >&2
  echo "  No puedo seguir: falta $1." >&2
  echo >&2
  echo "  $2" >&2
  echo >&2
  exit 1
}

command -v python3 >/dev/null \
  || falta "Python" "Instalalo desde https://www.python.org/downloads/ y vuelve a intentarlo."

python3 -c 'import numpy, scipy, soundfile' 2>/dev/null \
  || falta "las dependencias de Python" "Copia y pega esto en una terminal:

    cd \"$AQUI\" && python3 -m pip install -e ."

command -v cloudflared >/dev/null \
  || falta "cloudflared, que es lo que abre el tunel" "En Mac, copia y pega esto:

    brew install cloudflared

  En otros sistemas: https://github.com/cloudflare/cloudflared/releases"

command -v ffmpeg >/dev/null \
  || echo "  aviso: sin ffmpeg solo se podran leer .wav. En Mac: brew install ffmpeg" >&2
command -v yt-dlp >/dev/null \
  || echo "  aviso: sin yt-dlp no se podra importar por enlace. Instalalo: python3 -m pip install yt-dlp" >&2

LLAVE="$(python3 -c 'import secrets; print(secrets.token_hex(24))')"
PUERTO="${PUERTO:-8765}"

# Al salir -- Ctrl-C incluido -- se llevan por delante los dos procesos. Sin
# esto, el tunel queda abierto en segundo plano apuntando a un servicio muerto.
limpiar() { kill "${PID_SERVICIO:-}" "${PID_TUNEL:-}" 2>/dev/null || true; }
trap limpiar EXIT INT TERM

echo "arrancando el servicio en el puerto $PUERTO…"
ANYTHING_PIANO_TOKEN="$LLAVE" ANYTHING_PIANO_ORIGINS="$ORIGEN" \
  python3 -m anything_piano.server --host 127.0.0.1 --port "$PUERTO" \
  > /tmp/anything-piano-servicio.log 2>&1 &
PID_SERVICIO=$!

for _ in $(seq 20); do
  if curl -fsS "http://127.0.0.1:$PUERTO/health" >/dev/null 2>&1; then break; fi
  sleep 0.5
done
if ! curl -fsS "http://127.0.0.1:$PUERTO/health" >/dev/null 2>&1; then
  echo "el servicio no arranco. Mira /tmp/anything-piano-servicio.log" >&2
  exit 1
fi

echo "abriendo el tunel…"
cloudflared tunnel --url "http://127.0.0.1:$PUERTO" > /tmp/anything-piano-tunel.log 2>&1 &
PID_TUNEL=$!

TUNEL=""
for _ in $(seq 60); do
  TUNEL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/anything-piano-tunel.log | head -1 || true)"
  [[ -n "$TUNEL" ]] && break
  sleep 1
done
if [[ -z "$TUNEL" ]]; then
  echo "el tunel no dio direccion. Mira /tmp/anything-piano-tunel.log" >&2
  exit 1
fi

ENLACE="${APP_URL%/}/?servicio=$(python3 -c 'import sys,urllib.parse as u; print(u.quote(sys.argv[1], safe=""))' "$TUNEL")&llave=$LLAVE"

echo
echo "  Abre este enlace en la tableta y queda configurada:"
echo
echo "  $ENLACE"
echo

# Un codigo QR ahorra mandarse el enlace a uno mismo. Si no hay con que
# dibujarlo no pasa nada: el enlace de arriba sirve igual.
if command -v qrencode >/dev/null; then
  qrencode -t ANSIUTF8 "$ENLACE"
elif python3 -c 'import segno' 2>/dev/null; then
  python3 -c 'import sys,segno; segno.make(sys.argv[1]).terminal(compact=True)' "$ENLACE"
else
  echo "  (para un codigo QR aqui mismo: brew install qrencode)"
fi

command -v pbcopy >/dev/null && printf '%s' "$ENLACE" | pbcopy && echo "  Copiado al portapapeles."

echo
echo "  Deja esta ventana abierta mientras uses la app. Ctrl-C para parar."
wait
