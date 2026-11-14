FROM debian:bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-server \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /bin/bash opsh \
    && passwd -d opsh \
    && mkdir -p /home/opsh/.ssh /run/sshd \
    && chown -R opsh:opsh /home/opsh/.ssh

COPY entrypoint.sh /usr/local/bin/opsh-sshd
RUN chmod 0755 /usr/local/bin/opsh-sshd

EXPOSE 2222
ENTRYPOINT ["/usr/local/bin/opsh-sshd"]
