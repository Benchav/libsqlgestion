# Isolated SQLite -> PostgreSQL export worker.
#
# The official PostgreSQL image provides the temporary server, client tools and
# gosu. pgloader comes from the distribution (or the PGDG repository already
# configured in the PostgreSQL image). Keep the image pinned in production.
FROM postgres:16-bookworm

ENV DEBIAN_FRONTEND=noninteractive
ENV PYTHONDONTWRITEBYTECODE=1
ENV HOME=/tmp
ENV PATH=/usr/lib/postgresql/16/bin:${PATH}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        pgloader \
        python3 \
        tini \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /opt/export-worker
COPY worker.py entrypoint.sh ./
RUN chmod 0755 /opt/export-worker/entrypoint.sh /opt/export-worker/worker.py \
    && mkdir -p /exports \
    && chown postgres:postgres /exports

EXPOSE 8099
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/export-worker/entrypoint.sh"]
CMD ["python3", "-B", "/opt/export-worker/worker.py"]
