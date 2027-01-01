import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { imageSize } from '@entropy/compiler';
import { audioDuration } from '@entropy/compiler';
import { compileProject } from '@entropy/compiler';
import { makeEntryBundle } from '@entropy/compiler';
import { makeTar } from '@entropy/compiler';
import zlib from 'node:zlib';
import { readTar } from '@entropy/decompiler';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('colliding asset filename seeds cannot overwrite different media', () => {
  const first = new Uint8Array(24).fill(1), second = new Uint8Array(24).fill(2);
  const files = new Map([['/pic232789.png', first], ['/pic429192.png', second]]);
  const result = compileProject(`object "o":
  costume first_ "pic232789.png" size 1 1
  costume second_ "pic429192.png" size 1 1
end`, { path: '/entry.etp', host: {
    resolve: (base, file) => path.resolve(base, file),
    isFile: file => files.has(file), readFile: file => files.get(file) ?? null,
    readText: () => null,
  } });
  assert.deepEqual(result.errors, []);
  assert.equal(result.assets.length, 2);
  assert.notEqual(result.assets[0]!.target, result.assets[1]!.target);
  assert.deepEqual(result.assets.map(asset => files.get(asset.source)), [first, second]);
});

test('shared media is inspected and bundled once per compile without caching later edits', () => {
  const dir = '/assets';
  let width = 7, reads = 0;
  const host = {
    resolve: (base: string, file: string) => path.resolve(base, file),
    isFile: (file: string) => file === `${dir}/image.svg`,
    readFile: () => { reads++; return new TextEncoder().encode(`<svg width="${width}" height="2"></svg>`); },
    readText: () => null,
  };
  const source = `object "o":\n${Array.from({ length: 100 }, (_, i) => ` costume p${i} "image.svg"`).join('\n')}\nend`;
  const first = compileProject(source, { path: `${dir}/entry.etp`, host });
  assert.deepEqual(first.errors, []);
  assert.equal(reads, 1);
  assert.equal(first.assets.length, 1);
  assert.ok(first.project!.objects[0]!.sprite.pictures.every(picture => picture.dimension!.width === 7));
  width = 9;
  const second = compileProject(source, { path: `${dir}/entry.etp`, host });
  assert.equal(reads, 2);
  assert.ok(second.project!.objects[0]!.sprite.pictures.every(picture => picture.dimension!.width === 9));
});

test('conflicting saved dimensions on one shared image produce a warning without rewriting the project', () => {
  const source = `object "large":
  costume p "same.png" size 66 66
end
object "small":
  costume p "same.png" size 15 15
end`;
  const result = compileProject(source, { path: '/entry.etp' });
  assert.deepEqual(result.errors, []);
  const warning = result.warnings.find(item => item.code === 'conflicting-image-dimensions');
  assert.ok(warning, 'same image with incompatible dimensions should be diagnosed');
  assert.match(warning.help ?? '', /오브젝트의 size/);
  assert.equal(warning.related?.length, 1);
  const [large, small] = result.project!.objects;
  assert.equal(large!.sprite.pictures[0]!.filename, small!.sprite.pictures[0]!.filename);
  assert.deepEqual(large!.sprite.pictures[0]!.dimension, { width: 66, height: 66 });
  assert.deepEqual(small!.sprite.pictures[0]!.dimension, { width: 15, height: 15 });
});

test('shared image dimensions with different object scales do not warn', () => {
  const source = `object "large":
  costume p "same.png" size 88 88
  size = 75
end
object "small":
  costume p "same.png" size 88 88
  size = 17
end`;
  const result = compileProject(source, { path: '/entry.etp' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.warnings.some(item => item.code === 'conflicting-image-dimensions'), false);
  assert.equal(result.project!.objects[0]!.entity.scaleX, .75);
  assert.equal(result.project!.objects[1]!.entity.scaleX, .17);
});

test('PNG 헤더에서 원본 크기를 읽는다 (회귀)', () => {
  const bytes = fs.readFileSync(path.join(root, 'examples/cat_idle.png'));
  assert.deepEqual(imageSize(bytes), { width: 220, height: 350 });
});

const webp = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvBgABEAdQqKLUsoCBiOh/AAA=', 'base64');

test('WebP 의 VP8, VP8L, VP8X 크기와 잘린 헤더를 처리한다', () => {
  const lossless = Buffer.from(webp);
  assert.deepEqual(imageSize(lossless), { width: 7, height: 5 });

  const lossy = Buffer.from('524946461600000057454250565038200a0000000000009d012a07000500', 'hex');
  assert.deepEqual(imageSize(lossy), { width: 7, height: 5 });

  const extended = Buffer.from('5249464620000000574542504a554e4b010000000000565038580a00000010000000010203040506', 'hex');
  assert.deepEqual(imageSize(extended), { width: 0x030202, height: 0x060505 });
  assert.equal(imageSize(extended.subarray(0, -1)), null);
});

test('SVG 는 viewBox 에서 원본 크기를 읽는다', () => {
  const svg = Buffer.from(
    '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 490"></svg>',
    'utf-8',
  );
  assert.deepEqual(imageSize(svg), { width: 800, height: 490 });
});

test('SVG 는 width/height 속성을 viewBox 보다 먼저 쓴다', () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120px" height="80" viewBox="0 0 800 490"></svg>',
    'utf-8',
  );
  assert.deepEqual(imageSize(svg), { width: 120, height: 80 });
});

test('SVG 의 width/height 가 %(퍼센트) 뿐이면 무시하고 viewBox 로 넘어간다', () => {
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 640 360"></svg>',
    'utf-8',
  );
  assert.deepEqual(imageSize(svg), { width: 640, height: 360 });
});

test('크기를 전혀 알 수 없는 SVG 는 null 을 돌려준다 (makeAsset 이 100x100 으로 대체)', () => {
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>', 'utf-8');
  assert.equal(imageSize(svg), null);
});

test('실제로 디컴파일한 배경 SVG(새그림1.svg, 800x490)에서도 정확히 읽힌다', () => {
  const file = path.join(root, 'temp/dd_entropy/assets/image/새그림1.svg');
  if (!fs.existsSync(file)) return; // Skip only this asset check when the optional example directory is absent.
  const bytes = fs.readFileSync(file);
  assert.deepEqual(imageSize(bytes), { width: 800, height: 490 });
});

// Minimal WAV with 2.5 seconds of PCM data.
function wavFixture(seconds: any, byteRate = 88200) {
  const dataSize = Math.round(seconds * byteRate);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);            // Format chunk size.
  header.writeUInt16LE(1, 20);             // PCM format.
  header.writeUInt16LE(2, 22);             // Channel count.
  header.writeUInt32LE(44100, 24);         // Sample rate.
  header.writeUInt32LE(byteRate, 28);      // Bytes per second.
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, Buffer.alloc(dataSize)]);
}

// One 417-byte MPEG 1 Layer III stereo frame at 44.1 kHz and 128 kbps.
function mp3Frame() {
  const frame = Buffer.alloc(417);
  frame[0] = 0xff;
  frame[1] = 0xfb; // MPEG 1, Layer III, no CRC.
  frame[2] = 0x90; // 128 kbps, 44.1 kHz, no padding.
  frame[3] = 0x00; // Stereo mode.
  return frame;
}

test('WAV 는 fmt 의 초당 바이트로 data 청크를 나눈다', () => {
  assert.equal(audioDuration(wavFixture(2.5), '.wav'), 2.5);
  assert.equal(audioDuration(wavFixture(0.3), '.wav'), 0.3);
});

test('MP3 는 고정 비트레이트면 파일 크기로 잰다', () => {
  // One hundred 417-byte frames represent 2.6 seconds.
  const bytes = Buffer.concat(Array.from({ length: 100 }, mp3Frame));
  assert.equal(audioDuration(bytes, '.mp3'), 2.6);
});

test('MP3 앞의 ID3v2 태그와 뒤의 ID3v1 태그는 길이에서 뺀다', () => {
  const id3v2 = Buffer.alloc(2010);
  id3v2.write('ID3', 0, 'latin1');
  id3v2[6] = 0x00; id3v2[7] = 0x00; id3v2[8] = 0x0f; id3v2[9] = 0x50; // Synchsafe encoding of 2000.
  const id3v1 = Buffer.alloc(128);
  id3v1.write('TAG', 0, 'latin1');
  const audio = Buffer.concat(Array.from({ length: 100 }, mp3Frame));

  assert.equal(audioDuration(Buffer.concat([id3v2, audio, id3v1]), '.mp3'), 2.6);
});

test('MP3 에 Xing/Info 표가 있으면 프레임 수로 잰다 (VBR)', () => {
  // Use the VBR frame count rather than estimating from variable bitrates.
  const first = mp3Frame();
  first.write('Info', 36, 'latin1');       // MPEG 1 stereo places Xing 36 bytes after the frame header starts.
  first.writeUInt32BE(0x01, 40);           // Frame-count field is present.
  first.writeUInt32BE(200, 44);            // Two hundred frames at 1152 samples and 44100 Hz represent 5.2 seconds.
  const bytes = Buffer.concat([first, Buffer.alloc(999999)]);
  assert.equal(audioDuration(bytes, '.mp3'), 5.2);
});

test('소리가 아닌/깨진 파일은 null 을 돌려준다 (makeAsset 이 1초로 대체)', () => {
  assert.equal(audioDuration(Buffer.from('그냥 글자입니다'), '.mp3'), null);
  assert.equal(audioDuration(Buffer.alloc(0), '.wav'), null);
});

test('Entry 렌더러가 32비트 정수로 바꾸는 모양 크기를 경고한다', () => {
  const compile = (size: string) => compileProject(`object "o":\n costume c "x.png" size ${size}\nend`);
  for (const size of ['0 2', '0.5 1', '2147483648 10']) {
    assert.ok(compile(size).warnings.some(w => w.code === 'invalid-image-dimensions'), size);
  }
  assert.ok(!compile('1 2').warnings.some(w => w.code === 'invalid-image-dimensions'));
});

test('컴파일러는 for 를 안 적어도 소리 파일에서 길이를 재서 넣는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entropy-duration-'));
  fs.writeFileSync(path.join(dir, 'click.wav'), wavFixture(2.5));
  const main = path.join(dir, 'main.etp');
  const source = `scene "s":
  object "o":
    default costume 기본 "없음.png" size 10 10
    sound 딸깍 "click.wav"
    when start do
      play sound "딸깍"
    end
  end
end`;
  fs.writeFileSync(main, source);

  const result = compileProject(source, { path: main, assetDirs: [dir] });
  assert.ok(result.warnings.some((w) => w.code === 'missing-asset'));
  assert.equal(result.project!.objects[0].sprite.sounds[0].duration, 2.5);

  // Explicit dimensions take precedence when the asset file is not available yet.
  const declared = compileProject(source.replace('"click.wav"', '"click.wav" for 9'), { path: main, assetDirs: [dir] });
  assert.equal(declared.project!.objects[0].sprite.sounds[0].duration, 9);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('.ent 묶음에는 원본 그림만 담고 썸네일은 만들지 않는다', async () => {
  const source = `scene "s":
  object "o":
    default costume 달리기 "cat_run.png"
  end
end`;
  const result = compileProject(source, { path: path.join(root, 'x.etp'), assetDirs: [path.join(root, 'examples')] });
  assert.deepEqual(result.errors, []);

  const entries = await readTar(await makeEntryBundle(result.project!, result.assets));
  const names = entries.map((e) => e.name);
  const image = entries.find((e) => e.name.includes('/image/'));
  assert.ok(image, '그림이 담겨야 한다');
  assert.deepEqual(Buffer.from(image.data), fs.readFileSync(path.join(root, 'examples/cat_run.png')));
  assert.equal(names.some((n) => n.includes('/thumb/')), false);
  assert.ok(names.includes('temp/project.json'));
});

test('.ent 는 WebP와 Ogg 원본 바이트를 .png와 .mp3 경로에 담는다', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'entropy-media-paths-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ogg = Buffer.alloc(48);
  ogg.write('OggS');
  ogg.writeBigUInt64LE(120_000n, 6);
  ogg.write('\x01vorbis', 28, 'latin1');
  ogg.writeUInt32LE(48_000, 40);
  fs.writeFileSync(path.join(dir, 'picture.webp'), webp);
  fs.writeFileSync(path.join(dir, 'voice.ogg'), ogg);

  const result = compileProject(`object "media":
  costume picture "picture.webp"
  sound voice "voice.ogg"
end`, { path: path.join(dir, 'main.etp') });
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.warnings, []);
  const entries = await readTar(await makeEntryBundle(result.project!, result.assets));
  const { pictures: [picture], sounds: [sound] } = result.project!.objects[0]!.sprite;
  assert.equal(picture!.imageType, 'png');
  assert.deepEqual(picture!.dimension, { width: 7, height: 5 });
  assert.match(picture!.fileurl, /\.png$/);
  assert.equal(sound!.ext, '.mp3');
  assert.equal(sound!.duration, 2.5);
  assert.match(sound!.fileurl, /\.mp3$/);
  assert.deepEqual(Buffer.from(entries.find(entry => entry.name === picture!.fileurl)!.data), webp);
  assert.deepEqual(Buffer.from(entries.find(entry => entry.name === sound!.fileurl)!.data), ogg);
  assert.equal(audioDuration(ogg, '.mp3'), 2.5);
});

test('repacking can retain canonical archive paths with actual media', () => {
  const image = 'temp/aa/bb/image/aabbcc.png';
  const other = 'temp/xx/yy/image/aabbcc.png';
  const result = compileProject(`object "o":
  costume first_ "${image}" size 1 1
  costume second_ "${other}" size 1 1
end`, { path: '/entry.etp', preserveAssetPaths: true, host: {
    resolve: path.resolve, isFile: () => true, readFile: () => new Uint8Array(24), readText: () => null,
  } });
  assert.deepEqual(result.errors, []);
  assert.equal(result.assets.length, 2);
  assert.equal(result.assets[0]!.target, image);
  assert.notEqual(result.assets[1]!.target, image);
  assert.notEqual(result.assets[1]!.target, other);
});

test('missing archive assets and empty sounds keep stable paths', () => {
  const image = 'temp/aa/bb/image/aabbcc.png';
  const compiled = compileProject(`object "o":
  default costume p "${image}" size 10 20
  sound empty "" for 0
end`);
  assert.deepEqual(compiled.errors, []);
  assert.equal(compiled.project!.objects[0]!.sprite.pictures[0]!.fileurl, image);
  assert.equal(compiled.project!.objects[0]!.sprite.pictures[0]!.filename, 'aabbcc');
  assert.equal(compiled.project!.objects[0]!.sprite.sounds[0]!.fileurl, '');
  assert.equal(compiled.project!.objects[0]!.sprite.sounds[0]!.filename, '');
  assert.equal(compiled.project!.objects[0]!.sprite.sounds[0]!.duration, 0);
  assert.equal(compiled.project!.objects[0]!.sprite.sounds[0]!.ext, '.mp3');
});

test('TAR 은 긴 경로·gzip·pax 이름을 읽고 쓴다', async () => {
  const long = `temp/${'a'.repeat(80)}/${'b'.repeat(60)}.png`;
  const tar = makeTar([{ name: long, data: Buffer.from('x') }, { name: 'temp/한글.json', data: Buffer.alloc(513, 1) }]);
  for (const bytes of [tar, zlib.gzipSync(tar)]) {
    const entries = await readTar(bytes);
    assert.deepEqual(entries.map((e) => [e.name, e.data.length]), [[long, 1], ['temp/한글.json', 513]]);
    assert.strictEqual(entries[0]!.data.buffer, entries[1]!.data.buffer,
      '큰 .ent 자산을 항목마다 다시 복사하지 않는다');
  }
  // A pax header names the following entry.
  const record = (text: string) => { let n = text.length + 3; n = `${n} ${text}\n`.length; return `${n} ${text}\n`; };
  const pax = Buffer.from(record(`path=${long}/c.png`));
  const parts = makeTar([{ name: 'PaxHeader', data: pax }, { name: 'short', data: Buffer.from('y') }]);
  parts[156] = 'x'.charCodeAt(0);
  let sum = 0; parts.fill(0x20, 148, 156); for (const byte of parts.subarray(0, 512)) sum += byte;
  parts.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  assert.deepEqual((await readTar(parts)).map((e) => e.name), [`${long}/c.png`]);
  assert.throws(() => makeTar([{ name: `${'c'.repeat(200)}/x`, data: Buffer.alloc(0) }]), /너무 깁니다/);
});

test('TAR 크기 필드가 손상되면 엉뚱한 빈 묶음으로 읽지 않는다', async () => {
  const tar = makeTar([{ name: 'temp/project.json', data: Buffer.from('{}') }]);
  tar.write('not-octal\0', 124, 'ascii');
  await assert.rejects(readTar(tar), /크기 값.*올바른 8진수/);
});
