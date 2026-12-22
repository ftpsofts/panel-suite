import type { RequestContext } from './contracts.js';
import { ProtocolException } from './errors.js';

export class DisplayFormatter {
  public formatValue(
    raw: unknown,
    kind: string,
    ctx: RequestContext,
    masked = false,
    rawAuthorized = true,
    precision?: number,
  ): Record<string, unknown> {
    if (masked && !rawAuthorized) {
      const str = raw !== null && raw !== undefined ? String(raw) : '';
      const tail = str.length > 3 ? str.slice(-3) : '***';
      return {
        display: `***-${tail}`,
        masked: true,
        format_meta: {
          locale: ctx.locale,
          timezone: ctx.timezone,
          kind: 'text',
        },
      };
    }

    if (raw === null || raw === undefined) {
      return {
        display: '',
        raw: null,
        format_meta: {
          locale: ctx.locale,
          timezone: ctx.timezone,
          kind,
        },
      };
    }

    const effectivePrecision = precision ?? 2;
    let display: string;
    switch (kind) {
      case 'currency':
        display = this.formatCurrency(String(raw), ctx.locale, ctx.currency, effectivePrecision);
        break;
      case 'decimal':
        display = this.formatDecimal(String(raw), ctx.locale, effectivePrecision);
        break;
      case 'date':
        display = this.formatDateOnly(String(raw), ctx.locale);
        break;
      case 'datetime':
        display = this.formatDateTime(String(raw), ctx.locale, ctx.timezone);
        break;
      case 'relative_time':
        display = this.formatRelativeTime(String(raw), ctx.locale, ctx.clock.nowMillis());
        break;
      case 'boolean':
        display = Boolean(raw) ? 'Yes' : 'No';
        break;
      default:
        display = String(raw);
    }

    const meta: Record<string, unknown> = {
      locale: ctx.locale,
      timezone: ctx.timezone,
      kind,
    };
    if (kind === 'currency') meta.currency = ctx.currency;
    if (kind === 'currency' || kind === 'decimal') meta.precision = effectivePrecision;

    return {
      display,
      raw: typeof raw === 'boolean' || typeof raw === 'number' || typeof raw === 'string' ? raw : String(raw),
      format_meta: meta,
    };
  }

  private resolveNumberLocale(locale: string): string {
    if (locale.toLowerCase().startsWith('ar-eg') && !locale.includes('-u-nu-')) {
      return `${locale}-u-nu-arab`;
    }
    return locale;
  }

  private roundDecimal(decimalStr: string, precision: number): number {
    const n = Number(decimalStr);
    if (!Number.isFinite(n)) return 0;
    const factor = 10 ** precision;
    const rounded = Math.round((n + Number.EPSILON * Math.sign(n)) * factor) / factor;
    if (Math.abs(rounded) < factor ** -1 / 2) {
      return 0;
    }
    return Object.is(rounded, -0) ? 0 : rounded;
  }

  private formatCurrency(decimalStr: string, locale: string, currency: string, precision: number): string {
    const val = this.roundDecimal(decimalStr, precision);
    return new Intl.NumberFormat(this.resolveNumberLocale(locale), {
      style: 'currency',
      currency,
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    }).format(val);
  }

  private formatDecimal(decimalStr: string, locale: string, precision: number): string {
    const val = this.roundDecimal(decimalStr, precision);
    return new Intl.NumberFormat(this.resolveNumberLocale(locale), {
      style: 'decimal',
      minimumFractionDigits: precision,
      maximumFractionDigits: precision,
    }).format(val);
  }

  /**
   * Date-only values NEVER undergo timezone conversion (PRD §4).
   */
  private formatDateOnly(dateStr: string, locale: string): string {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr);
    if (!m) return dateStr;
    const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0));
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(dt);
  }

  private formatDateTime(isoUtc: string, locale: string, timezone: string): string {
    const dt = new Date(isoUtc);
    if (Number.isNaN(dt.getTime())) return isoUtc;
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      timeZoneName: 'short',
      timeZone: timezone,
    }).format(dt);
  }

  private formatRelativeTime(isoUtc: string, locale: string, refMillis: number): string {
    const dt = new Date(isoUtc);
    if (Number.isNaN(dt.getTime())) return isoUtc;
    const diffSec = Math.round((dt.getTime() - refMillis) / 1000);
    const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    const abs = Math.abs(diffSec);
    if (abs < 60) return rtf.format(diffSec, 'second');
    if (abs < 3600) return rtf.format(Math.trunc(diffSec / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.trunc(diffSec / 3600), 'hour');
    return rtf.format(Math.trunc(diffSec / 86400), 'day');
  }
}

export class InputParser {
  private static readonly ARABIC_DIGITS: Record<string, string> = {
    '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4',
    '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
    '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4',
    '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  };

  public parseDecimal(rawInput: unknown, ctx: RequestContext, precision = 2): string | null {
    if (rawInput === null || rawInput === undefined || rawInput === '') {
      return null;
    }
    const str = String(rawInput).trim();
    if (str === '') {
      return null;
    }
    if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(str)) {
      return this.normalizeScale(str, precision);
    }

    const parts = new Intl.NumberFormat(ctx.locale).formatToParts(1234.5);
    const decimalSep = parts.find((p) => p.type === 'decimal')?.value ?? '.';
    const groupSep = parts.find((p) => p.type === 'group')?.value ?? ',';

    let normalized = str.replace(/[٠-٩۰-۹]/g, (ch) => InputParser.ARABIC_DIGITS[ch] ?? ch);
    for (const sep of [groupSep, '\u066C', '\u00A0', '\u202F', ' ']) {
      if (sep) normalized = normalized.split(sep).join('');
    }
    for (const dec of [decimalSep, '\u066B']) {
      if (dec && dec !== '.') normalized = normalized.split(dec).join('.');
    }
    normalized = normalized.replace(/[\u2212\u061C]/g, '-');

    if (!/^-?[0-9]+(?:\.[0-9]+)?$/.test(normalized)) {
      throw new ProtocolException('VALIDATION_FAILED', `Invalid localized number '${str}' for locale '${ctx.locale}'.`);
    }

    return this.normalizeScale(normalized, precision);
  }

  private normalizeScale(canonical: string, precision: number): string {
    const negative = canonical.startsWith('-');
    const unsigned = negative ? canonical.slice(1) : canonical;
    const [rawInt = '0', rawFrac = ''] = unsigned.split('.', 2);
    const intPart = rawInt.replace(/^0+/, '') || '0';
    const fracPart = rawFrac.slice(0, precision).padEnd(precision, '0');
    const result = precision > 0 ? `${intPart}.${fracPart}` : intPart;
    if (/^0+(?:\.0+)?$/.test(result)) {
      return result;
    }
    return (negative ? '-' : '') + result;
  }
}
