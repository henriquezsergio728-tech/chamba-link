# 0006. Cloudflare Origin CA certificate behind the Cloudflare proxy

## Context

`chambalink.stream` needs HTTPS. DNS for the domain is hosted on Cloudflare, and both the apex and `www` records are proxied, so every client connection terminates at Cloudflare and Cloudflare opens a separate connection to the origin. The origin needs a certificate that Cloudflare can validate. The alternative was a publicly trusted certificate from Let's Encrypt, issued and renewed with certbot on the VM.

## Decision

Terminate TLS in nginx with a Cloudflare Origin CA certificate, serve clients through the Cloudflare proxy, and set Cloudflare's SSL/TLS mode to Full (strict). The RSA 2048 private key is generated on the VM, and only the CSR is submitted to Cloudflare.

## Consequences

- No renewal automation exists. The certificate expires on 2041-12-01.
- Cloudflare sends no expiry notifications for Origin CA certificates.
- The certificate is trusted only by Cloudflare. A client that reaches the origin directly gets an untrusted-certificate error unless it trusts Cloudflare Origin CA, and browsers trust the site only while the records are proxied.
- Full (strict) makes Cloudflare reject the origin if it presents a certificate that does not validate against Cloudflare Origin CA.
- The private key is on the application host and, root-only under `/etc/chambalink/secrets/` and `/etc/ssl/chambalink/`, on each node provisioned with [`ops/node/bootstrap.sh`](../../ops/node/bootstrap.sh) ([ADR 0016](0016-application-node-provisioning.md)).
- The certificate is bound to the hostnames, not to the VM, so the same certificate and key work on any origin behind the Cloudflare proxy.

**2026-12-05: reissued for a new hostname.** The site was previously served at `chambalink.online`, registered at GoDaddy. On 2026-12-05 at 06:44:06 UTC the registry record for that domain changed to four `awsdns` name servers, and the project had no access to the registrar account to change them back. The application moved to `chambalink.stream`, registered at Cloudflare Registrar, with DNS on Cloudflare and both records proxied. Because the certificate is bound to the hostnames, a new Cloudflare Origin CA certificate was issued the same day for `chambalink.stream` and `*.chambalink.stream`, from an RSA 2048 key generated on the application host with `openssl`, with only the CSR submitted to Cloudflare. It expires on 2041-12-01 at 07:22 GMT and is installed at the same paths as the previous one: `/etc/ssl/chambalink/origin.pem` and `origin.key`, and `origin.pem` and `origin.key` under `/etc/chambalink/secrets/` on the second application node.
