FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
# opencv sin interfaz gráfica: más liviano para servidor
RUN pip install --no-cache-dir -r requirements.txt \
 && pip uninstall -y opencv-python \
 && pip install --no-cache-dir opencv-python-headless \
 && useradd --system --no-create-home lector
COPY app.py .
USER lector
ENV HILOS=2 LADO_MAX=1024
EXPOSE 8088
HEALTHCHECK --interval=60s --timeout=5s CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:8088/salud',timeout=4)"
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8088", "--workers", "1"]
