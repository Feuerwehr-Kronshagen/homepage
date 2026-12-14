# ADR 0026: Security-Header im Webserver setzen

## Kontext

Die Website ist eine statische Hugo-Seite ohne externe Skripte, Styles, Fonts oder eingebettete Inhalte. Bisher
liefert NGINX keine Security-Header aus und gibt seine Versionsnummer preis. Besucher sind dadurch unnötig anfällig für
Clickjacking, MIME-Sniffing, Downgrade-Angriffe und eingeschleuste Skripte (Issue #179).

## Entscheidung

1. Die Security-Header werden zentral in `ansible/playbooks/files/nginx/snippets/security-headers.conf` gepflegt und
   per `include` auf `http`-Ebene der `nginx.conf` eingebunden, damit sie für alle Server-Blöcke gelten (auch die
   von Certbot verwalteten HTTPS-Blöcke).
2. Die Content-Security-Policy ist restriktiv: Alle Ressourcen nur von der eigenen Origin (`'self'`), kein
   `'unsafe-inline'`, keine Einbettung in fremde Seiten (`frame-ancestors 'none'`).
3. Inline-Skripte, Inline-Event-Handler (`onclick=…`) und `style`-Attribute werden im Code nicht verwendet; Styles
   gehören in die SCSS-Dateien, Skripte in `assets/js`.
4. HSTS startet mit kurzer `max-age` (1 Tag), ohne `includeSubDomains` und ohne `preload`. Die Laufzeit wird erhöht,
   sobald der Betrieb stabil ist.
5. `server_tokens off;` ist in der `nginx.conf` aktiv.

## Konsequenzen

1. Externe Inhalte (z. B. Karten, Videos, Webfonts von Drittanbietern) brauchen eine bewusste Anpassung der CSP.
2. Wird in einem `server`- oder `location`-Block ein eigenes `add_header` gesetzt, muss dort das Snippet erneut
   eingebunden werden, da NGINX sonst alle geerbten Header verwirft.
3. Die Header werden mit dem nächtlichen `admin`-Workflow ausgerollt, also erst nach dem Merge in `main`.
