# Live Office service: Python standard library only, no pip install.
FROM python:3.13-slim
RUN useradd --system --uid 10001 --no-create-home office
WORKDIR /app
COPY service/server.py /app/server.py
# assets-limezu.js: licensed art, copied only when it was built into web/ on this machine (never committed)
COPY web/index.html web/office.js web/assets.js web/live.js web/music.js web/voices.js web/officepixel.ttf web/favicon.ico web/icon-192.png web/assets-limezu.j[s] /app/web/
# music/: licensed lo-fi tracks (THIRD_PARTY.md), laid in web/music/ on this machine; the folder itself is in git, the tracks are not
COPY web/music/ /app/web/music/
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
# a new named volume copies the owner of this folder, so the service (uid 10001) can write names.json
# COPY keeps the mode of the file on the build machine (0600 or 0640 there), so make the files readable for uid 10001
RUN mkdir -p /data /app/web && chown 10001:10001 /data && chmod -R a+rX /app/server.py /app/web
USER 10001
EXPOSE 8080/tcp 9998/udp
HEALTHCHECK --interval=30s --timeout=4s --start-period=5s CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=3).read()==b'ok' else 1)"]
CMD ["python", "/app/server.py", "--config", "/config/config.json"]
