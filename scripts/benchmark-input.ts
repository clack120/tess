// Coordinates are relative to the displayed stage, independent of viewport size.
export function parseStageClick(value: string | undefined): [number, number] | null {
  if (value === undefined) return null;
  const parts = value.split(',');
  if (parts.length !== 2 || parts.some(part => !part.trim())) throw new Error('Click must be two comma-separated stage fractions.');
  const values = parts.map(Number);
  if (values.some(number => !Number.isFinite(number) || number < 0 || number >= 1)) throw new Error('Click fractions must be at least 0 and less than 1.');
  return [values[0]!, values[1]!];
}
