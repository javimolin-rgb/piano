#!/usr/bin/env bash
# Doble clic en Mac: abre una ventana de Terminal y publica el servicio.
# Es el mismo publicar.sh; existe solo porque Finder no ejecuta archivos .sh
# al hacer doble clic y si los .command.
cd "$(dirname "$0")" && exec ./publicar.sh "$@"
