#!/usr/bin/env bash
# Prüft, ob die Produktion erreichbar ist und korrekt ausgeliefert wird (Ticket #55).
# Scheitert (Exit-Code 1), wenn ein Check auch nach einem Wiederholungsversuch fehlschlägt.
#
# Konfiguration über Umgebungsvariablen:
#   DOMAIN         Apex-Domain (Standard: feuerwehr-kronshagen.de)
#   MAX_TIME       maximale Antwortzeit in Sekunden (Standard: 5)
#   CERT_MIN_DAYS  minimale Restlaufzeit der TLS-Zertifikate in Tagen (Standard: 14)
#   EXPECTED_TEXT  Text, der auf der Startseite vorkommen muss (Standard: Feuerwehr Kronshagen)
#   RETRY_DELAY    Wartezeit vor dem Wiederholungsversuch in Sekunden (Standard: 20)

set -uo pipefail

DOMAIN="${DOMAIN:-feuerwehr-kronshagen.de}"
MAX_TIME="${MAX_TIME:-5}"
CERT_MIN_DAYS="${CERT_MIN_DAYS:-14}"
EXPECTED_TEXT="${EXPECTED_TEXT:-Feuerwehr Kronshagen}"
RETRY_DELAY="${RETRY_DELAY:-20}"

CURL_OPTS=(--silent --show-error --max-time "$MAX_TIME" --user-agent "FFK-Monitoring/1.0")
failures=()
results=()

# Startseite: Status 200, Antwortzeit, erwarteter Inhalt
check_page() {
  local url="$1" body meta code time
  body="$(mktemp)"
  if ! meta="$(curl "${CURL_OPTS[@]}" --output "$body" --write-out '%{http_code} %{time_total}' "$url" 2>&1)"; then
    rm -f "$body"
    echo "nicht erreichbar oder Timeout > ${MAX_TIME}s (${meta})"
    return 1
  fi
  read -r code time <<<"$meta"
  if [[ "$code" != "200" ]]; then
    rm -f "$body"
    echo "HTTP ${code} statt 200"
    return 1
  fi
  if ! grep -qF "$EXPECTED_TEXT" "$body"; then
    rm -f "$body"
    echo "erwarteter Text \"${EXPECTED_TEXT}\" fehlt"
    return 1
  fi
  rm -f "$body"
  echo "HTTP 200 in ${time}s"
}

# Weiterleitung: Status 301 und Ziel
check_redirect() {
  local url="$1" target="$2" meta code location
  if ! meta="$(curl "${CURL_OPTS[@]}" --output /dev/null --write-out '%{http_code} %{redirect_url}' "$url" 2>&1)"; then
    echo "nicht erreichbar oder Timeout > ${MAX_TIME}s (${meta})"
    return 1
  fi
  read -r code location <<<"$meta"
  if [[ "$code" != "301" || "$location" != "$target" ]]; then
    echo "HTTP ${code} nach \"${location}\" statt 301 nach \"${target}\""
    return 1
  fi
  echo "301 nach ${location}"
}

# TLS-Zertifikat: gültig für den Hostnamen und noch mindestens CERT_MIN_DAYS Tage
check_cert() {
  local host="$1" cert enddate
  if ! cert="$(openssl s_client -connect "${host}:443" -servername "$host" -verify_hostname "$host" \
    -verify_return_error </dev/null 2>/dev/null | openssl x509 2>/dev/null)"; then
    echo "Zertifikat nicht abrufbar oder ungültig"
    return 1
  fi
  enddate="$(openssl x509 -noout -enddate <<<"$cert" | cut -d= -f2)"
  if ! openssl x509 -noout -checkend $((CERT_MIN_DAYS * 86400)) <<<"$cert" >/dev/null; then
    echo "läuft in weniger als ${CERT_MIN_DAYS} Tagen ab (${enddate})"
    return 1
  fi
  echo "gültig bis ${enddate}"
}

# Führt einen Check aus und wiederholt ihn einmal, um kurze Netzprobleme abzufangen
run() {
  local name="$1" out
  shift
  if out="$("$@")"; then
    results+=("✅ ${name}: ${out}")
    return
  fi
  echo "::warning::${name}: ${out} – neuer Versuch in ${RETRY_DELAY}s"
  sleep "$RETRY_DELAY"
  if out="$("$@")"; then
    results+=("✅ ${name}: ${out} (2. Versuch)")
  else
    results+=("❌ ${name}: ${out}")
    failures+=("${name}: ${out}")
  fi
}

run "Startseite https://${DOMAIN}/" check_page "https://${DOMAIN}/"
run "Startseite https://www.${DOMAIN}/" check_page "https://www.${DOMAIN}/"
run "Redirect http://${DOMAIN}/" check_redirect "http://${DOMAIN}/" "https://${DOMAIN}/"
run "Redirect http://www.${DOMAIN}/" check_redirect "http://www.${DOMAIN}/" "https://www.${DOMAIN}/"
for host in "$DOMAIN" "www.${DOMAIN}" "test.${DOMAIN}"; do
  run "Zertifikat ${host}" check_cert "$host"
done

printf '%s\n' "${results[@]}"
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  {
    echo "## Monitoring Produktion"
    echo
    printf -- '- %s\n' "${results[@]}"
  } >>"$GITHUB_STEP_SUMMARY"
fi

if ((${#failures[@]} > 0)); then
  for f in "${failures[@]}"; do
    echo "::error::${f}"
  done
  exit 1
fi
