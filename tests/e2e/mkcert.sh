#!/bin/zsh
set -e
mkdir -p /tmp/chrometest/certs
cd /tmp/chrometest/certs
openssl req -x509 -newkey rsa:2048 -nodes -keyout key.pem -out cert.pem -days 365 \
  -subj "/CN=mp.weixin.qq.com" \
  -addext "subjectAltName=DNS:mp.weixin.qq.com" 2>/dev/null
echo CERT_OK
