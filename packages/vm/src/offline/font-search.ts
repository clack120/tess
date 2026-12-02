// content is the lower-cased JSON text, matching the offline loader's original
// substring search (including names outside font fields).
export function offlineFonts<T extends { family: string }>(faces: T[], content: string): T[] {
  if (content.length < 65_536) {
    return faces.filter(face => face.family === 'Nanum Gothic' || content.includes(face.family.toLowerCase()));
  }
  const found = new Set<string>();
  let remaining = [...new Set(faces.map(face => face.family.toLowerCase()))];
  if (remaining.includes('')) found.add('');
  remaining = remaining.filter(name => name.length > 0).sort((a, b) => b.length - a.length);
  try {
    let from = 0;
    while (remaining.length) {
      // Search only names that have not been found. Restart just after the
      // match start so overlapping family names retain includes() semantics.
      const pattern = remaining.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
      const regex = new RegExp(pattern, 'g');
      regex.lastIndex = from;
      const match = regex.exec(content);
      if (!match) break;
      for (const name of remaining) if (match[0].includes(name)) found.add(name);
      remaining = remaining.filter(name => !found.has(name));
      from = match.index + 1;
    }
  } catch {
    // If a browser cannot compile the alternation, retain the original path.
    return faces.filter(face => face.family === 'Nanum Gothic' || content.includes(face.family.toLowerCase()));
  }
  return faces.filter(face => face.family === 'Nanum Gothic' || found.has(face.family.toLowerCase()));
}
