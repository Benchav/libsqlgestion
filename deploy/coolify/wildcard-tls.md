# Wildcard database TLS in Coolify

LibSQLite generates one hostname per database:

```text
<subdomain>.<id>.db.example.com
```

Those hostnames are created after the database is provisioned, so a certificate
must be issued on demand. **HTTP-01 cannot issue a wildcard certificate.** Use
DNS-01.

## 1. DNS

Create this record at your DNS provider:

```text
*.db.example.com  A  <server IPv4>
```

If you use Cloudflare proxying, keep the record **DNS only** for database
hostnames unless you have verified WebSocket/libSQL traffic through the proxy.

## 2. Create a DNS-01 resolver in Traefik

Coolify manages Traefik. Depending on your Coolify version, the static proxy
configuration is under `/data/coolify/proxy/` and the dynamic configuration under
`/data/coolify/proxy/dynamic/`.

The requirement is a Traefik certificate resolver with a DNS challenge, for
example:

```yaml
certificatesResolvers:
  letsencrypt-dns:
    acme:
      email: admin@example.com
      storage: /letsencrypt/acme.json
      dnsChallenge:
        provider: cloudflare
        resolvers:
          - 1.1.1.1:53
          - 8.8.8.8:53
```

Traefik's lego provider reads the token from:

```env
CF_DNS_API_TOKEN=<Cloudflare token with Zone:DNS:Edit on example.com>
```

Restart the Coolify proxy after changing its static configuration.

> If your Coolify installation does not let you edit the proxy static config,
> use a custom Traefik or a Coolify custom-proxy setup. A normal Coolify
> HTTP-01 resolver cannot issue certificates for the dynamically generated
> database hostnames.

## 3. Point LibSQLite at the resolver

In the LibSQLite Coolify resource:

```env
DB_PUBLIC_DOMAIN=db.example.com
TRAEFIK_CERT_RESOLVER=letsencrypt-dns
TRAEFIK_ENTRYPOINT=https
```

Use the exact resolver name you created. The backend writes that resolver into
the runtime container's Traefik labels.

Redeploy LibSQLite, then create a database. Traefik will request a certificate
for the generated hostname through DNS-01.

## 4. Verify

```bash
curl -vI https://<database>.<id>.db.example.com
openssl s_client -connect <database>.<id>.db.example.com:443 \
  -servername <database>.<id>.db.example.com </dev/null 2>/dev/null \
  | openssl x509 -noout -subject -issuer -dates
```

Then test the actual libSQL connection with the token from the panel.

## Alternatives

- **Per-host DNS records with HTTP-01**: create an A record and certificate for
  each database manually. This breaks the "create a database and use it
  immediately" workflow.
- **Pre-provisioned wildcard certificate**: mount `fullchain.pem` and `privkey.pem`
  into Traefik and use a file-based certificate resolver. More operational work,
  but avoids exposing a DNS API token to Traefik.
- **Panel-only mode**: no public database hostnames. Use Studio and the panel.

## Security notes

- Use a Cloudflare token scoped to `Zone:DNS:Edit` for the database zone only.
- Do not commit the token to Git.
- Rotate the token if it is exposed.
- Back up the Traefik ACME storage (`acme.json`) if you rely on it.
