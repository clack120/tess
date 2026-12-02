// Match Entry's conversions and decimal arithmetic while keeping fast paths for ordinary doubles.

// Match Entry number slots: parseFloat, then zero if parsing fails.
export function num(value: unknown): number {
  // Skip string conversion for numbers, but retain Entry's zero fallback for NaN and negative zero.
  if (typeof value === 'number') {
    return value || 0;
  }
  const n = parseFloat(value as string);
  return n || 0;
}

export function str(value: unknown): string {
  return String(value);
}

// Numeric text keeps its numeric truthiness; other text is true.
export function bool(value: unknown): boolean {
  if (value === undefined) {
    return false;
  }
  const n = Number(value);
  return isNaN(n) ? true : Boolean(n);
}

export function field(value: unknown): number {
  return Number(value);
}

const MINUS = 45;
const DOT = 46;
const ZERO = 48;
const NINE = 57;

// Match Entry's numeric syntax without a leading dot; scan directly to avoid regex overhead.
export function isNumber(value: unknown): boolean {
  if (typeof value === 'number') {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }
  const length = value.length;
  let at = value.charCodeAt(0) === MINUS ? 1 : 0;
  const start = at;
  while (at < length) {
    const code = value.charCodeAt(at);
    if (code < ZERO || code > NINE) {
      break;
    }
    at += 1;
  }
  if (at === start) {
    return false;
  }
  if (at === length) {
    return true;
  }
  if (value.charCodeAt(at) === DOT) {
    for (at += 1; at < length; at += 1) {
      const code = value.charCodeAt(at);
      if (code < ZERO || code > NINE) break;
    }
    if (at === length) return true;
  }
  const exponent = value.charCodeAt(at++);
  if (exponent !== 69 && exponent !== 101) return false;
  const sign = value.charCodeAt(at);
  if (sign === MINUS || sign === 43) at++;
  const exponentStart = at;
  for (; at < length; at += 1) {
    const code = value.charCodeAt(at);
    if (code < ZERO || code > NINE) {
      return false;
    }
  }
  return at > exponentStart;
}

// Use plain doubles once decimal rounding cannot recover additional precision.
const MAX_DECIMALS = 20;

// Stop counting decimals once snap would leave the value unchanged.
const DECIMAL_CAP = MAX_DECIMALS + 1;

const TENS: number[] = Array.from({ length: DECIMAL_CAP + 1 }, (_, at) => 10 ** at);

// Above this limit the decimal product no longer needs residual correction.
const EXACT_LIMIT = 2 ** 53;

// Dekker's double-splitting constant: 2 ** 27 + 1.
const SPLIT = 134217729;

// Test decimal round trips without strings; use a product residual below the exact-integer limit.
function readsBack(a: number, places: number): boolean {
  const ten = TENS[places]!;
  const scaled = a * ten;
  if (scaled >= EXACT_LIMIT) {
    return true;
  }
  const splitA = SPLIT * a;
  const highA = splitA - (splitA - a);
  const lowA = a - highA;
  const splitTen = SPLIT * ten;
  const highTen = splitTen - (splitTen - ten);
  const lowTen = ten - highTen;
  const error = ((highA * highTen - scaled) + highA * lowTen + lowA * highTen) + lowA * lowTen;
  let rounded = Math.floor(scaled);
  // Add the residual to frac - 0.5 so rounding cannot absorb it into frac.
  if (scaled - rounded - 0.5 + error >= 0) {
    rounded += 1;
  }
  return rounded / ten === a;
}

export function decimalsBelow(a: number, limit: number): number {
  // Find the shortest decimal tail by search because every longer tail also round-trips.
  let low = 1;
  let high = limit;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (readsBack(a, middle)) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return low;
}

// Count table decimal tails once so the kernel can reuse them on every read.
export function decimals(x: number): number {
  if (Number.isInteger(x)) {
    return 0;
  }
  return decimalsBelow(x < 0 ? -x : x, DECIMAL_CAP);
}

// Entry constructs BigNumber from each number's decimal spelling. Preserve those
// exact decimals until the final conversion to a JavaScript number.
const decimalPartsCache = new Map<number, [bigint, number]>();
const DECIMAL_PARTS_CACHE_LIMIT = 1024;

function decimalParts(value: number): [bigint, number] {
  const cached = decimalPartsCache.get(value);
  if (cached) return cached;
  const text = String(value);
  const e = text.indexOf('e');
  const dot = text.indexOf('.');
  const end = e < 0 ? text.length : e;
  const digits = dot < 0 ? text.slice(0, end) : text.slice(0, dot) + text.slice(dot + 1, end);
  const exponent = (e < 0 ? 0 : Number(text.slice(e + 1))) - (dot < 0 ? 0 : end - dot - 1);
  const result: [bigint, number] = [BigInt(digits), exponent];
  // Bound memory when scripts generate many distinct values.
  if (decimalPartsCache.size >= DECIMAL_PARTS_CACHE_LIMIT) decimalPartsCache.clear();
  decimalPartsCache.set(value, result);
  return result;
}

// These decimal powers occur in the normal input range. Larger exponents keep
// the exact general path without growing a cache for unusual inputs.
const BIG_TENS = Array.from({ length: 33 }, (_, i) => 10n ** BigInt(i));
const bigTen = (exponent: number): bigint => BIG_TENS[exponent] ?? 10n ** BigInt(exponent);

// Scripts often evaluate the same two divisions for many objects in turn.
// Keep only the last two finite, nonzero-operand results; a cache miss still
// uses the exact decimal path below.
let divisionA1 = NaN, divisionB1 = NaN, divisionResult1 = NaN;
let divisionA2 = NaN, divisionB2 = NaN, divisionResult2 = NaN;

// If both the coefficient and 10^|exponent| are exact doubles, IEEE arithmetic
// rounds the same exact decimal rational as Number's decimal string parser.
function decimalNumber(coefficient: bigint, exponent: number): number {
  if (exponent >= -15 && exponent <= 15 && coefficient >= -9007199254740991n && coefficient <= 9007199254740991n) {
    const n = Number(coefficient);
    return exponent < 0 ? n / TENS[-exponent]! : n * TENS[exponent]!;
  }
  return Number(`${coefficient}e${exponent}`);
}

function decimalArithmetic(a: number, b: number, op: 'add' | 'sub' | 'mul' | 'div'): number {
  const result = op === 'add' ? a + b : op === 'sub' ? a - b : op === 'mul' ? a * b : a / b;
  if (!Number.isFinite(a) || !Number.isFinite(b) || (op === 'div' && b === 0)) return result;
  // Exact integer calculations avoid decimal parsing and allocation in hot loops.
  if (Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(result)
      && (op !== 'div' || Number.isInteger(result))) return result;
  if ((op === 'mul' && (a === 0 || b === 0)) || (op === 'div' && a === 0)) return result;
  // Addition or subtraction of zero preserves the exact decimal value. Keep
  // this after the integer path, which also handles the signs of zero.
  if ((op === 'add' && (a === 0 || b === 0)) || (op === 'sub' && b === 0)) return result;
  if (op === 'div') {
    if (a === divisionA1 && b === divisionB1) return divisionResult1;
    if (a === divisionA2 && b === divisionB2) {
      const previousA = divisionA1, previousB = divisionB1, previousResult = divisionResult1;
      divisionA1 = divisionA2; divisionB1 = divisionB2; divisionResult1 = divisionResult2;
      divisionA2 = previousA; divisionB2 = previousB; divisionResult2 = previousResult;
      return divisionResult1;
    }
  }
  const [left, leftExp] = decimalParts(a);
  const [right, rightExp] = decimalParts(b);
  if (op === 'mul') return decimalNumber(left * right, leftExp + rightExp);
  if (op === 'div') {
    // BigNumber uses 20 decimal places, rounding halfway away from zero.
    const shift = leftExp - rightExp + MAX_DECIMALS;
    const numerator = shift >= 0 ? left * bigTen(shift) : left;
    const denominator = shift < 0 ? right * bigTen(-shift) : right;
    let quotient = numerator / denominator;
    const remainder = numerator % denominator;
    const magnitude = (n: bigint) => n < 0n ? -n : n;
    if (magnitude(remainder) * 2n >= magnitude(denominator)) {
      quotient += (numerator < 0n) !== (denominator < 0n) ? -1n : 1n;
    }
    const value = quotient === 0n && (a < 0) !== (b < 0) ? -0 : decimalNumber(quotient, -MAX_DECIMALS);
    divisionA2 = divisionA1; divisionB2 = divisionB1; divisionResult2 = divisionResult1;
    divisionA1 = a; divisionB1 = b; divisionResult1 = value;
    return value;
  }
  const exponent = Math.min(leftExp, rightExp);
  const l = left * bigTen(leftExp - exponent);
  const r = right * bigTen(rightExp - exponent);
  return decimalNumber(op === 'add' ? l + r : l - r, exponent);
}

export function addNum(a: number, b: number): number { return decimalArithmetic(a, b, 'add'); }
export function subNum(a: number, b: number): number { return decimalArithmetic(a, b, 'sub'); }
export function mulNum(a: number, b: number): number { return decimalArithmetic(a, b, 'mul'); }
export function divNum(a: number, b: number): number { return decimalArithmetic(a, b, 'div'); }

// The kernel supplies cached decimal tails; exact decimal operations need only operands.
export function addNumWith(a: number, b: number, _ta: number, _tb: number): number { return addNum(a, b); }
export function subNumWith(a: number, b: number, _ta: number, _tb: number): number { return subNum(a, b); }
export function mulNumWith(a: number, b: number, _ta: number, _tb: number): number { return mulNum(a, b); }

// PLUS concatenates unless both raw operands are numbers.
export function calcPlus(left: unknown, right: unknown): number | string {
  const leftValue: unknown = isNumber(left) ? num(left) : left;
  const rightValue: unknown = isNumber(right) ? num(right) : right;
  if (typeof leftValue === 'number' && typeof rightValue === 'number') {
    return addNum(leftValue, rightValue);
  }
  return (leftValue as string) + (rightValue as string);
}

// Compare as numbers when Entry recognizes numeric text.
function comparable(value: unknown): unknown {
  if (typeof value === 'string' && value.length) {
    const n = Number(value);
    if (!isNaN(n)) {
      return n;
    }
  }
  return value;
}

export function cmpEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  return comparable(a) === comparable(b);
}

// Entry uses loose inequality here while equality stays strict.
export function cmpNotEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a !== b;
  // eslint-disable-next-line eqeqeq
  return comparable(a) != comparable(b);
}

export function cmpGreater(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a > b;
  return (comparable(a) as number) > (comparable(b) as number);
}

export function cmpLess(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a < b;
  return (comparable(a) as number) < (comparable(b) as number);
}

export function cmpGreaterEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a >= b;
  return (comparable(a) as number) >= (comparable(b) as number);
}

export function cmpLessEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return a <= b;
  return (comparable(a) as number) <= (comparable(b) as number);
}

// Evaluate both and/or operands before combining them.
export function andOf(a: unknown, b: unknown): boolean {
  return Boolean(a) && Boolean(b);
}

export function orOf(a: unknown, b: unknown): boolean {
  return Boolean(a) || Boolean(b);
}

// Legacy boolean blocks use getBooleanValue, which returns the converted number itself.
export function legacyLogic(a: unknown, b: unknown, and: boolean): number | boolean {
  const convert = (value: unknown): number | boolean => {
    if (value === undefined) return false;
    const number = Number(value);
    return Number.isNaN(number) ? true : number;
  };
  const left = convert(a);
  const right = convert(b);
  return and ? left && right : left || right;
}

export function clamp(value: number, min: number, max: number): number {
  if (value > max) {
    return max;
  }
  if (value < min) {
    return min;
  }
  return value;
}

// Entry's decimal modulo keeps the divisor's sign.
export function mod(value: number, divisor: number): number {
  // For a positive value already below an integer divisor, Entry's 64-digit
  // decimal mod/add/mod is exact in this range: an IEEE double has at most 17
  // significant decimal digits, leaving ample room below the 64-digit limit.
  // This is the common direction-normalization path during animation.
  if (value >= 1e-30 && value < divisor && divisor <= 1e12 && Number.isSafeInteger(divisor)) return value;
  if (value === 0 && divisor > 0 && Number.isFinite(divisor)) return 0;
  const r = ((value % divisor) + divisor) % divisor;
  if (!Number.isFinite(value) || !Number.isFinite(divisor) || divisor <= 0) return r;
  if (Number.isSafeInteger(value) && Number.isSafeInteger(divisor)
      && Math.abs(divisor) <= Number.MAX_SAFE_INTEGER / 2) return r;
  const [left, leftExp] = decimalParts(value);
  const [right, rightExp] = decimalParts(divisor);
  const exponent = Math.min(leftExp, rightExp);
  const a = left * 10n ** BigInt(leftExp - exponent);
  const b = right * 10n ** BigInt(rightExp - exponent);
  // Entry uses mathjs BigNumber (64 significant digits) for positive divisors.
  // Its chained mod/add/mod rounds the addition before the second modulo.
  const round64 = (n: bigint): bigint => {
    const negative = n < 0n;
    const absolute = negative ? -n : n;
    const extra = absolute.toString().length - 64;
    if (extra <= 0) return n;
    const scale = 10n ** BigInt(extra);
    let quotient = absolute / scale;
    if ((absolute % scale) * 2n >= scale) quotient += 1n;
    return (negative ? -quotient : quotient) * scale;
  };
  let remainder = a % b;
  if (remainder < 0n) remainder = round64(remainder + b);
  const sum = round64(remainder + b);
  return Number(`${sum % b}e${exponent}`);
}

// Keep leading-zero numeric text as text so names such as 007 survive.
export function parseNumber(value: unknown): number | string | false {
  if (typeof value === 'string') {
    if ((isNumber(value) && value[0] === '0') || (value[0] === '0' && value[1]?.toLowerCase() === 'x')) {
      return value;
    }
    if (isNumber(value)) {
      return Number(value);
    }
  } else if (typeof value === 'number' && isNumber(value)) {
    return value;
  }
  return false;
}

// Match Entry's reported size rounding with Number(value.toFixed(places)).
export function fixed(value: number, places: number): number {
  return Number(value.toFixed(places));
}

// Expand short hex and treat invalid colors as black, matching Entry.
export function hexToRgb(value: unknown): { r: number; g: number; b: number } {
  const text = String(value ?? '');
  let hex = text[0] === '#' ? text : `#${text}`;
  if (hex.length === 4) {
    hex = `#${hex[1]}${hex[1]}${hex[2]}${hex[2]}${hex[3]}${hex[3]}`;
  }
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    hex = '#000000';
  }
  return {
    r: parseInt(hex.slice(1, 3), 16),
    g: parseInt(hex.slice(3, 5), 16),
    b: parseInt(hex.slice(5, 7), 16),
  };
}

export function rgbToHex(r: number, g: number, b: number): string {
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

export function hexColor(value: unknown): string {
  const { r, g, b } = hexToRgb(value);
  return rgbToHex(r, g, b);
}
