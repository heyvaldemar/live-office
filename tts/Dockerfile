# Live Office speech server: Silero and Piper (Russian), Kokoro (English), on the CPU (PyTorch's CPU-only build). The
# models come from a read-only folder (tts/fetch_models.py fills it once), so the container runs without any way out
# (compose: network "speech", internal).
FROM python:3.12-slim
RUN useradd --system --uid 10002 --no-create-home speech
WORKDIR /app
COPY tts/requirements.txt /app/requirements.txt
# torch's tests, C++ headers and test programs are not needed to run a model (about 230 MB): only torch_shm_manager stays
RUN pip install --no-cache-dir --disable-pip-version-check -r /app/requirements.txt \
 && cd "$(python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')/torch" \
 && rm -rf test include && find bin -type f ! -name torch_shm_manager -delete
COPY tts/server.py tts/models.json /app/
RUN chmod -R a+rX /app
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 10002
EXPOSE 5002/tcp
HEALTHCHECK --interval=30s --timeout=4s --start-period=60s CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:5002/healthz', timeout=3).read()==b'ok' else 1)"]
CMD ["python", "/app/server.py", "--models", "/models", "--bind", "0.0.0.0", "--port", "5002", "--warm"]
