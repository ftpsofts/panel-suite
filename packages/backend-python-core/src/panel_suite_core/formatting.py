from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import math
import re
from typing import Any
from zoneinfo import ZoneInfo

from babel.dates import format_date, format_datetime, format_timedelta
from babel.numbers import format_currency, format_decimal

from .contracts import RequestContext, SystemClock


_CURRENCY_DECIMALS: dict[str, int] = {
    "JPY": 0,
    "KRW": 0,
    "VND": 0,
    "KWD": 3,
    "BHD": 3,
    "OMR": 3,
    "JOD": 3,
    "TND": 3,
}

_ARABIC_DIGITS = str.maketrans("0123456789", "٠١٢٣٤٥٦٧٨٩")
_TO_WESTERN_DIGITS = str.maketrans("٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹", "01234567890123456789")


def _babel_locale(bcp47: str, numeric: bool = False) -> str:
    norm = bcp47.replace("-", "_")
    if numeric and norm.lower().startswith("ar") and "@numbers=" not in norm:
        return f"{norm}@numbers=arab"
    return norm


def _to_decimal(value: Any) -> Decimal | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        return None
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return None


def _quantize_half_up(d: Decimal, precision: int) -> Decimal:
    q = Decimal("1") if precision <= 0 else Decimal("1." + ("0" * precision))
    rounded = d.quantize(q, rounding=ROUND_HALF_UP)
    if rounded == 0:
        return Decimal("0").quantize(q)
    return rounded


class DisplayFormatter:
    def format_value(
        self,
        value: Any,
        kind: str,
        ctx: RequestContext,
        masked: bool = False,
        authorized_raw: bool = True,
        precision: int | None = None,
    ) -> dict[str, Any]:
        norm_kind = "text" if kind == "masked_text" else (kind or "text")
        meta: dict[str, Any] = {
            "locale": ctx.locale,
            "timezone": ctx.timezone,
            "kind": norm_kind,
        }

        if masked or not authorized_raw:
            raw_str = "" if value is None else str(value)
            suffix = raw_str[-3:] if len(raw_str) > 3 else "***"
            return {
                "display": f"***-{suffix}",
                "masked": True,
                "format_meta": meta,
            }

        if value is None or value == "":
            return {"display": "", "raw": value, "format_meta": meta}

        if norm_kind == "currency":
            cur = ctx.currency or "USD"
            prec = precision if precision is not None else _CURRENCY_DECIMALS.get(cur.upper(), 2)
            meta["currency"] = cur
            meta["precision"] = prec
            d = _to_decimal(value)
            if d is None:
                return {"display": str(value), "raw": value, "format_meta": meta}
            rounded = _quantize_half_up(d, prec)
            pattern = None
            if prec == 0:
                pattern = "¤#,##0"
            else:
                pattern = f"¤#,##0.{'0' * prec}"
            disp = format_currency(
                rounded,
                cur.upper(),
                format=pattern,
                locale=_babel_locale(ctx.locale, numeric=True),
                currency_digits=False,
            )
            cur_code = cur.upper()
            disp = re.sub(rf"^(-?){re.escape(cur_code)}(?=\d)", "\\g<1>" + cur_code + "\u00a0", disp)
            if ctx.locale.lower().startswith("ar-eg") or ctx.locale.lower().startswith("ar_eg"):
                disp = disp.translate(_ARABIC_DIGITS).replace(",", "٬").replace(".", "٫")
            return {"display": disp, "raw": value, "format_meta": meta}

        if norm_kind in ("decimal", "number"):
            prec = precision if precision is not None else 2
            meta["precision"] = prec
            d = _to_decimal(value)
            if d is None:
                return {"display": str(value), "raw": value, "format_meta": meta}
            rounded = _quantize_half_up(d, prec)
            pat = "#,##0" if prec == 0 else f"#,##0.{'0' * prec}"
            loc_str = _babel_locale(ctx.locale, numeric=True)
            disp = format_decimal(rounded, format=pat, locale=loc_str)
            if ctx.locale.lower().startswith("ar-eg") or ctx.locale.lower().startswith("ar_eg"):
                disp = disp.translate(_ARABIC_DIGITS).replace(",", "٬").replace(".", "٫")
            return {"display": disp, "raw": value, "format_meta": meta}

        if norm_kind == "date":
            raw_s = str(value).strip()
            try:
                if "T" in raw_s:
                    iso = raw_s[:-1] + "+00:00" if raw_s.endswith("Z") else raw_s
                    dt = datetime.fromisoformat(iso)
                    if dt.tzinfo is None:
                        dt = dt.replace(tzinfo=timezone.utc)
                    d_obj: date = dt.astimezone(ZoneInfo(ctx.timezone)).date()
                else:
                    d_obj = date.fromisoformat(raw_s[:10])
                disp = format_date(d_obj, format="MMM d, y", locale=_babel_locale(ctx.locale))
                return {"display": disp, "raw": value, "format_meta": meta}
            except Exception:
                return {"display": str(value), "raw": value, "format_meta": meta}

        if norm_kind == "datetime":
            raw_s = str(value).strip()
            try:
                iso = raw_s[:-1] + "+00:00" if raw_s.endswith("Z") else raw_s
                dt = datetime.fromisoformat(iso)
                if dt.tzinfo is None:
                    dt = dt.replace(tzinfo=timezone.utc)
                local_dt = dt.astimezone(ZoneInfo(ctx.timezone))
                tz_abbr = local_dt.tzname() or "UTC"
                if ctx.locale.lower().startswith("en"):
                    month_abbr = format_date(local_dt.date(), format="MMM d, y", locale=_babel_locale(ctx.locale))
                    hour12 = local_dt.hour % 12 or 12
                    ampm = "AM" if local_dt.hour < 12 else "PM"
                    disp = f"{month_abbr}, {hour12}:{local_dt.minute:02d}:{local_dt.second:02d} {ampm} {tz_abbr}"
                else:
                    disp = format_datetime(local_dt, format="medium", locale=_babel_locale(ctx.locale))
                return {"display": disp, "raw": value, "format_meta": meta}
            except Exception:
                return {"display": str(value), "raw": value, "format_meta": meta}

        if norm_kind == "relative_time":
            raw_s = str(value).strip()
            try:
                iso = raw_s[:-1] + "+00:00" if raw_s.endswith("Z") else raw_s
                target = datetime.fromisoformat(iso)
                if target.tzinfo is None:
                    target = target.replace(tzinfo=timezone.utc)
                ref = ctx.clock.now_utc() if ctx.clock else SystemClock().now_utc()
                diff_sec = int(round((target - ref).total_seconds()))
                disp = format_timedelta(diff_sec, granularity="second", add_direction=True, locale=_babel_locale(ctx.locale))
                return {"display": disp, "raw": value, "format_meta": meta}
            except Exception:
                return {"display": str(value), "raw": value, "format_meta": meta}

        return {"display": str(value), "raw": value, "format_meta": meta}


class InputParser:
    def parse_decimal(self, raw_input: str, locale: str) -> dict[str, Any]:
        s = raw_input.strip().translate(_TO_WESTERN_DIGITS)
        if not s:
            return {"ok": False, "error": "Empty numeric input."}
        # Normalize Arabic & European separators
        s = s.replace("\u00a0", "").replace(" ", "")
        s = s.replace("٬", "").replace("٫", ".")
        loc = locale.lower()
        if loc.startswith("de") or loc.startswith("fr") or loc.startswith("es"):
            s = s.replace(".", "").replace(",", ".")
        else:
            s = s.replace(",", "")
        s = re.sub(r"^[^\d\-+.]+", "", s)
        try:
            d = Decimal(s)
            if not d.is_finite():
                return {"ok": False, "error": "Non-finite numeric value."}
            return {"ok": True, "value": f"{d:.2f}" if "." in s else str(d)}
        except InvalidOperation:
            return {"ok": False, "error": f"Invalid numeric format for locale {locale}."}
