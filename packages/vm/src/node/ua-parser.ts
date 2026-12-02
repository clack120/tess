import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../../node_modules/ua-parser-js/', import.meta.url);

// Adapt the package's CommonJS/UMD entry to browser modules without exposing globals.
export function uaParserModule(): string {
  const source = fs.readFileSync(fileURLToPath(new URL('src/ua-parser.js', root)), 'utf8');
  const license = fs.readFileSync(fileURLToPath(new URL('license.md', root)), 'utf8');
  return `/* UAParser.js license:\n${license.replaceAll('*/', '* /')}\n*/\nlet module = { exports: {} };\nlet exports = module.exports;\n${source}\nexport default module.exports;\n`;
}
