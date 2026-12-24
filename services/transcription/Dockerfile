# Contenedor del servicio de transcripcion.
#
# Lleva lo que la transcripcion necesita y nada mas: Python con numpy/scipy,
# ffmpeg para decodificar lo que no sea wav, y yt-dlp para los enlaces. Se
# parte de la imagen "slim" porque la completa son cientos de megas que se
# bajan en cada despliegue y no se usan nunca.
FROM python:3.12-slim

# ffmpeg decodifica mp3, m4a y lo que baje yt-dlp. ca-certificates hace falta
# para que yt-dlp pueda hablar por https: la imagen slim no las trae.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Las dependencias van antes que el codigo para que cambiar una linea de
# Python no obligue a recompilar scipy en cada despliegue.
RUN pip install --no-cache-dir numpy scipy soundfile yt-dlp

# El paquete no se instala: `python -m` pone el directorio de trabajo en la
# ruta de busqueda, asi que copiarlo basta. Un `pip install -e .` aqui solo
# anade una forma mas de que falle el despliegue -- necesita setuptools y una
# tabla build-system -- sin aportar nada.
COPY anything_piano ./anything_piano

# El proceso no corre como root: si alguien consigue que yt-dlp haga algo raro,
# que no lo haga con todos los permisos.
RUN useradd --create-home --uid 10001 piano && chown -R piano /app
USER piano

# El hosting impone el puerto por PORT y da por muerto lo que escuche en
# 127.0.0.1, asi que fuera hay que escuchar en todas las interfaces. Eso solo
# se permite con llave: ANYTHING_PIANO_TOKEN es obligatoria aqui.
ENV HOST=0.0.0.0 PORT=8765 PYTHONUNBUFFERED=1
EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD \
  python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ['PORT'] + '/health', timeout=4)"

CMD ["python", "-m", "anything_piano.server"]
