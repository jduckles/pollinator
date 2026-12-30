FROM code.forgejo.org/forgejo/runner:6.3.1

RUN apk add --no-cache curl jq

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

VOLUME /data
ENTRYPOINT ["/entrypoint.sh"]
