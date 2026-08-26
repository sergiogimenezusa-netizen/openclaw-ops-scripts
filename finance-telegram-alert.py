#!/usr/bin/env python3
"""Watcher de vencimientos: lee Agenda OpenClaw y manda alertas por Telegram.

Flujo real: Google Sheets (fuente) -> Agenda OpenClaw (solo fecha de vencimiento)
-> este script -> Telegram.

Convención de eventos (solo vencimiento, sin "Fondear"):
  - "Cobro <Servicio>"  -> fecha de vencimiento / débito
  - "Pago <Servicio>"   -> variante

Avisa en tres momentos por evento:
  - 3 días antes del vencimiento
  - 1 día antes
  - el mismo día del vencimiento

Dedupe por evento + umbral: cada aviso se manda una sola vez.
"""
import argparse
import json
import os
import re
import subprocess
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

WORKSPACE = Path("/root/.openclaw/workspace")
OPENCLAW_CONFIG = Path("/root/.openclaw/openclaw.json")
AGENDA_BIN = Path("/root/.openclaw/bin/agenda-openclaw")
STATE_PATH = WORKSPACE / "memory" / "finance-telegram-alert-state.json"

TZ = ZoneInfo("America/Argentina/Buenos_Aires")
DEFAULT_CHAT_ID = os.environ.get("FINANCE_ALERT_CHAT_ID", "")
DEFAULT_WINDOW_DAYS = 4

# Umbrales de aviso: días antes del vencimiento.
REMIND_DAYS = {3, 1, 0}

# Solo eventos de vencimiento (ya no se usa "Fondear").
PREFIXES = ("Cobro ", "Pago ", "Vence ")

DOW_ES = {
    0: "Lunes",
    1: "Martes",
    2: "Miércoles",
    3: "Jueves",
    4: "Viernes",
    5: "Sábado",
    6: "Domingo",
}


def load_json(path: Path, fallback):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return fallback


def write_json(path: Path, value) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


def list_events(from_dt: datetime, to_dt: datetime) -> list[dict]:
    """Lista eventos de Agenda OpenClaw usando el wrapper local."""
    result = subprocess.run(
        [
            str(AGENDA_BIN),
            "events",
            "--from", from_dt.astimezone(TZ).strftime("%Y-%m-%d"),
            "--to", to_dt.astimezone(TZ).strftime("%Y-%m-%d"),
        ],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or result.stdout.strip() or "agenda-openclaw events falló")
    payload = json.loads(result.stdout)
    events = payload.get("events") or payload.get("items") or []
    if isinstance(payload, list):
        events = payload
    return [e for e in events if isinstance(e, dict)]


def event_date(event: dict) -> datetime:
    start = event.get("start", {})
    raw = start.get("dateTime") or start.get("date")
    if not raw:
        raise ValueError("evento sin fecha de inicio")
    if len(raw) == 10:  # evento todo el día
        return datetime.fromisoformat(f"{raw}T09:00:00").replace(tzinfo=TZ)
    if raw.endswith("Z"):
        return datetime.fromisoformat(raw.replace("Z", "+00:00")).astimezone(TZ)
    dt = datetime.fromisoformat(raw)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=TZ)
    return dt.astimezone(TZ)


def matches(summary: str) -> bool:
    s = (summary or "").strip()
    if not s:
        return False
    low = s.lower()
    return low.startswith(tuple(p.lower() for p in PREFIXES))


def extract_monto(description: str) -> str:
    if not description:
        return ""
    m = re.search(r"monto:\s*([^\n]+)", description, re.IGNORECASE)
    return m.group(1).strip() if m else ""


def telegram_token() -> str:
    config = load_json(OPENCLAW_CONFIG, {})
    token = (
        config.get("channels", {})
        .get("telegram", {})
        .get("accounts", {})
        .get("default", {})
        .get("botToken")
    )
    if not token:
        raise RuntimeError("No encontré botToken de Telegram en openclaw.json")
    return token


def send_telegram(chat_id: str, text: str, dry_run: bool) -> None:
    if dry_run:
        print("[DRY-RUN] " + text)
        return
    token = telegram_token()
    body = urlencode({"chat_id": chat_id, "text": text}).encode("utf-8")
    req = Request(
        f"https://api.telegram.org/bot{token}/sendMessage",
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urlopen(req, timeout=20) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if not payload.get("ok"):
        raise RuntimeError(f"Telegram rechazó el mensaje: {payload}")


def prune_state(state: dict, now: datetime) -> dict:
    sent = state.get("sent", {})
    keep_after = (now - timedelta(days=60)).isoformat()
    filtered = {k: v for k, v in sent.items() if isinstance(v, str) and v >= keep_after}
    return {"sent": filtered, "lastRunAt": now.isoformat()}


def relative_label(days_left: int, start_at: datetime) -> str:
    day = DOW_ES[start_at.weekday()]
    if days_left == 0:
        return f"HOY ({day} {start_at:%d/%m})"
    if days_left == 1:
        return f"mañana ({day} {start_at:%d/%m})"
    return f"en {days_left} días ({day} {start_at:%d/%m})"


def test_send(chat_id: str, now: datetime, dry_run: bool) -> int:
    """Modo prueba: lista próximos vencimientos y manda el mensaje real."""
    horizon = now + timedelta(days=120)
    events = list_events(now, horizon)
    items = []
    for event in events:
        summary = (event.get("summary") or "").strip()
        if not matches(summary):
            continue
        try:
            start_at = event_date(event)
        except ValueError:
            continue
        items.append((start_at, summary, extract_monto(event.get("description", ""))))

    items.sort(key=lambda i: i[0])
    if not items:
        text = "Test de alerta: no hay vencimientos próximos en el calendario."
    else:
        lines = []
        for start_at, summary, monto in items:
            line = f"💳 {summary}"
            if monto:
                line += f" ({monto})"
            line += f" — {DOW_ES[start_at.weekday()]} {start_at:%d/%m}"
            lines.append(line)
        text = "Test de alerta de vencimientos\n\n" + "\n".join(lines)

    send_telegram(chat_id, text, dry_run)
    print(json.dumps({"ok": True, "test": True, "sent": not dry_run, "messagePreview": text}, ensure_ascii=False, indent=2))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--chat-id", default=DEFAULT_CHAT_ID)
    parser.add_argument("--window-days", type=int, default=DEFAULT_WINDOW_DAYS)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--test", action="store_true",
                        help="Envía un mensaje real por Telegram con los próximos vencimientos, sin tocar el estado de dedupe.")
    args = parser.parse_args()

    if not args.chat_id:
        print(json.dumps({"ok": False, "error": "Falta FINANCE_ALERT_CHAT_ID o --chat-id"}, ensure_ascii=False))
        return 2

    now = datetime.now(TZ)

    if args.test:
        return test_send(args.chat_id, now, args.dry_run)

    horizon = now + timedelta(days=args.window_days)

    state = prune_state(load_json(STATE_PATH, {"sent": {}}), now)
    sent = state.get("sent", {})

    events = list_events(now, horizon)
    hits = []
    for event in events:
        summary = (event.get("summary") or "").strip()
        if not matches(summary):
            continue
        try:
            start_at = event_date(event)
        except ValueError:
            continue

        today = now.date()
        days_left = (start_at.date() - today).days
        if days_left not in REMIND_DAYS:
            continue

        # dedupe: un aviso por evento + umbral (T-3, T-1, T-0)
        dedupe_key = f"{summary}|T-{days_left}"
        if dedupe_key in sent:
            continue

        hits.append((days_left, start_at, summary, extract_monto(event.get("description", ""))))
        sent[dedupe_key] = now.isoformat()

    state["sent"] = sent
    write_json(STATE_PATH, state)

    payload = {
        "ok": True,
        "now": now.isoformat(),
        "windowDays": args.window_days,
        "hitCount": len(hits),
    }

    if hits:
        # más urgente primero
        hits.sort(key=lambda h: h[0])
        lines = []
        for days_left, start_at, summary, monto in hits:
            line = f"💳 {summary}"
            if monto:
                line += f" ({monto})"
            line += f" — {relative_label(days_left, start_at)}"
            lines.append(line)
        text = "Recordatorio de vencimientos\n\n" + "\n".join(lines)
        send_telegram(args.chat_id, text, args.dry_run)
        payload["sent"] = True
        payload["messagePreview"] = text
    else:
        payload["sent"] = False

    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, indent=2))
        raise
