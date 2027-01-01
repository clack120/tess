import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import vm from 'node:vm';
import { compileProject } from '@entropy/compiler';
import { exportHtml, exportZip } from '../packages/vm/src/node/export.ts';
import { uaParserModule } from '../packages/vm/src/node/ua-parser.ts';

function unzip(data: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>(); let at = 0;
  while (data.readUInt32LE(at) === 0x04034b50) {
    const compressed = data.readUInt32LE(at + 18), nameLength = data.readUInt16LE(at + 26), extra = data.readUInt16LE(at + 28);
    const name = data.subarray(at + 30, at + 30 + nameLength).toString();
    const start = at + 30 + nameLength + extra;
    files.set(name, zlib.inflateRawSync(data.subarray(start, start + compressed))); at = start + compressed;
  }
  return files;
}

test('browser parser module exports the security-patched version without leaving a bare import', async () => {
  const code = uaParserModule();
  assert.match(code, /UAParser\.js v1\.0\.42/);
  assert.match(code, /MIT License/);
  const context = vm.createContext({ window: { navigator: {} } });
  vm.runInContext(code.replace('export default module.exports;', 'this.UAParserResult = module.exports;'), context);
  assert.equal(new context.UAParserResult('Mozilla/5.0 (iPad; CPU OS 16_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148').getDevice().type, 'tablet');
});

test('ZIP and standalone HTML export include the parser and its import mapping', () => {
  const result = compileProject('object "a":\n when start do\n end\nend');
  assert.deepEqual(result.errors, []);
  const options = { project: result.project!, assets: result.assets, name: 'device' };
  const zip = unzip(exportZip(options).data);
  assert.match(zip.get('index.html')!.toString(), /"ua-parser-js":"\.\/vm\/ua-parser\.mjs"/);
  assert.match(zip.get('vm/ua-parser.mjs')!.toString(), /UAParser\.js v1\.0\.42/);
  assert.match(zip.get('vm/web/device.js')!.toString(), /from ['"]ua-parser-js['"]/);
  const html = exportHtml(options).data.toString();
  assert.match(html, /ua-parser-js/);
  assert.match(html, /UAParser\.js v1\.0\.42/);
});
