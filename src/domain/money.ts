import { ValidationError } from './errors.js';

const DECIMAL_PATTERN = /^(?:0|[1-9]\d*)(?:\.(\d{1,2}))?$/;
const MINOR_SCALE = 100n;

/**
 * Parses a decimal string (up to 2 fractional digits) into integer minor units (bigint).
 * Avoids floating-point arithmetic in all money paths.
 */
export function parseNonNegativeAmount(
  raw: unknown,
  fieldName = 'amount'
): bigint {
  if (typeof raw !== 'string') {
    throw new ValidationError(`${fieldName} must be a decimal string`);
  }

  const trimmed = raw.trim();
  if (trimmed !== raw || trimmed.length === 0) {
    throw new ValidationError(
      `${fieldName} must be a non-empty decimal string without leading/trailing whitespace`
    );
  }

  const match = DECIMAL_PATTERN.exec(trimmed);
  if (!match) {
    throw new ValidationError(
      `${fieldName} must be a valid decimal string with up to 2 decimal places (e.g. "10.50")`
    );
  }

  const [wholePart, fracPart = ''] = trimmed.split('.');
  const whole = BigInt(wholePart!);
  const paddedFrac = fracPart.padEnd(2, '0');
  const frac = BigInt(paddedFrac);

  return whole * MINOR_SCALE + frac;
}

/**
 * Parses a strictly positive decimal string (> 0.00) into integer minor units (bigint).
 */
export function parsePositiveAmount(
  raw: unknown,
  fieldName = 'amount'
): bigint {
  const minor = parseNonNegativeAmount(raw, fieldName);
  if (minor <= 0n) {
    throw new ValidationError(`${fieldName} must be greater than zero`);
  }
  return minor;
}

/**
 * Formats integer minor units (bigint) into a fixed 2-decimal string (e.g. 1050n -> "10.50").
 */
export function formatAmount(minorUnits: bigint): string {
  const sign = minorUnits < 0n ? '-' : '';
  const abs = minorUnits < 0n ? -minorUnits : minorUnits;
  const whole = abs / MINOR_SCALE;
  const frac = (abs % MINOR_SCALE).toString().padStart(2, '0');
  return `${sign}${whole.toString()}.${frac}`;
}
