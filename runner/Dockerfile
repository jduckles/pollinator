FROM code.forgejo.org/forgejo/runner:7.0.0

USER root
RUN apk add --no-cache curl jq
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

VOLUME /data
ENTRYPOINT ["/entrypoint.sh"]
