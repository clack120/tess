export { parse, parseOrThrow, check, validate } from "@entropy/parser";
export {
  compileProject,
  createCompileCache,
  ENTRY_PROJECT_JSON_LIMIT,
  makeEntryBundle,
  makeTar,
  verifyEntryProject,
} from "@entropy/compiler";
export { serveProject } from "@entropy/player";
export { decompileEnt, decompileProject } from "@entropy/decompiler";
export * as builtins from "@entropy/core/builtins";

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { compactLargeProject, parseEntryBlockData, stripBlockIds } from '@entropy/core';
import type {
  AssetFile,
  CompileCache,
  EntryProject,
  SourceMap,
} from "@entropy/compiler";
import type { DecompileDiagnostic, DecompileResult, RawEntity, TarEntry } from '@entropy/decompiler';
import type { RunningServer as EntryServer } from "@entropy/player";
import type { RunningServer as VmServer } from "@entropy/vm";

type RunningServer = (EntryServer | VmServer) & {
  update(next: {
    project: EntryProject;
    assets?: AssetFile[];
    sourceMap?: SourceMap;
  }): void;
};

interface CliOptions {
  assets: string[];
  out?: string;
  name?: string;
  port?: number;
  noOpen?: boolean;
  noReload?: boolean;
  stripIds?: boolean;
  optimize?: boolean;
  scalarBanks?: boolean;
  scalarBankMap?: boolean | 'embedded';
  keepVariables?: string[];
  boost?: boolean;
  entry?: boolean;
  quality?: number;
  stage?: { width: number; height: number };
  fps?: number;
  warnings?: boolean;
  sizes?: boolean;
  keepSvg?: boolean;
  noAssets?: boolean;
  verify?: boolean;
  strict?: boolean;
  rounds?: number;
  report?: string;
  // Reuse parsed files across watch rebuilds.
  cache?: CompileCache;
}
import { spawn } from "node:child_process";
import { parse } from "@entropy/parser";
import {
  compileProject,
  createCompileCache,
  makeEntryBundle,
} from "@entropy/compiler";
import { serveProject } from "@entropy/player";
import { serveVm } from "@entropy/vm";
import * as out from "./src/output.ts";

const UPLOAD_USAGE = `사용법: entropy upload <작품.ent|.json|.etp | 그림·소리 파일...> <올릴 곳> [--mp3] [--recheck-assets] [-o 결과.json]

그림과 소리를 .ent에 넣어 원본 그대로 올립니다. SVG에는 같은 이름의 PNG가 필요합니다.

올릴 곳 (하나를 고릅니다)
  --create-new-project      작품 파일로 새 비공개 작품을 만듭니다.
  --project-id <ID|주소>     내 작품을 작품 파일 내용으로 덮어씁니다. 덮어쓰기 전 내용은
                            ~/.local/state/entropy/backups에 남깁니다.
  --only-raw-assets         그림·소리만 올리고, 작품의 모양·소리 목록에 넣을 수 있는
                            JSON을 출력합니다. 작품 파일 대신 그림·소리 파일을 줘도 됩니다.

작품 파일
  .ent    엔트리 오프라인 작품 파일
  .etp    Entropy 소스. build처럼 컴파일해서 올립니다
          (--assets, --name, --no-strict, --optimize, --scalar-banks, --scalar-bank-map, --embed-scalar-bank-map, --keep-variable 사용 가능)
  .json   엔트리 작품 JSON. 그림·소리는 JSON 옆(풀어 둔 .ent라면 temp/ 아래)에서 찾고,
          없는 것은 이미 엔트리에 있어야 합니다. 없으면 올리지 않습니다.

선택
  --mp3                     MP3가 아닌 소리(FLAC, OGG, WAV …)를 ffmpeg로 320kb/s MP3로
                            바꿔 올립니다. 빼면 원본을 그대로 .mp3 이름으로 올립니다.
                            엔트리는 .mp3 이름의 소리만 저장하기 때문입니다. 원본 FLAC은
                            크롬·파이어폭스에서 재생을 확인했고 사파리는 확인하지 않았습니다.
  --recheck-assets          캐시를 건너뛰고 엔트리에 있는 파일의 바이트를 다시 확인합니다.
  -o <파일>                  결과 JSON을 저장합니다.

로그인: ENTRY_USERNAME, ENTRY_PASSWORD 환경 변수
기존 작품에 넣거나 파일만 올릴 때는 파일을 나르는 작품을 잠깐 만들었다 바로 지우므로
계정에 그 기록이 남습니다.

예
  entropy upload 작품.ent --create-new-project
  entropy upload 작품.etp --project-id https://playentry.org/ws/6b0f…
  entropy upload 배경.png 효과음.flac --only-raw-assets -o 목록.json`;

const USAGE = `사용법
  entropy check      <파일.etp|파일.ent> 문법·의미 또는 3회 왕복 호환성 검사
  entropy build      <파일.etp> [-o 출력] 엔트리 작품으로 컴파일
  entropy run        <파일.etp>          컴파일 후 브라우저에서 실행
  entropy ast        <파일.etp>          AST 구조 출력
  entropy decompile  <파일.ent> [-o 폴더]  기존 엔트리 작품을 Entropy 소스로 디컴파일
  entropy download   <작품 주소|ID|요청.json|-> [--local|--server] [-o 파일.ent]
  entropy upload     <작품.ent|.json|.etp|그림·소리...> <올릴 곳>  엔트리에 원본 그대로 올리기 (entropy upload 로 자세히)

옵션
  -o, --out <경로>   출력 파일 또는 폴더를 지정합니다.
                     - build 명령 시: 확장자가 .json이면 project.json으로,
                       .ent이면 tar 묶음으로 저장합니다.
                     - decompile 명령 시: entry.etp, var.etp, func.etp,
                       scene/ 및 objects/의 소스와 에셋을 저장합니다.
                       (기본값: <파일 이름>_entropy/)
  --assets <폴더>    모양 및 소리 파일을 검색할 폴더를 지정합니다. (여러 번 지정 가능)
  --name <이름>      작품 이름을 지정합니다. (기본값: project 블록의 title)
  --port <번호>      run 명령 시 사용할 포트 번호를 지정합니다.
                     (기본값: Entropy 2014 · 엔트리 실행기 2013,
                      사용 중인 경우 빈 포트 자동 할당)
  --no-open          run 명령 시 브라우저를 자동으로 열지 않도록 설정합니다.
  --no-reload        run 명령 시 소스가 변경되어도 자동 새로고침을 하지 않습니다.
  --strip-ids        build 명령 시 블록 id를 빼서 작품 크기를 줄입니다. 실행에는 문제없지만
                     엔트리 에디터가 새로 붙이는 id가 큰 작품에서 겹칠 수 있습니다.
  --optimize         상수를 전파·계산하고, 도달할 수 없는 코드와 미사용 함수를 제거합니다.
  --scalar-banks     정적으로 읽고 대입하는 숨김 전역 변수를 리스트 슬롯으로 묶습니다.
  --scalar-bank-map  뱅크를 만들고 project.json에 디버깅용 슬롯 이름을 기록합니다.
  --embed-scalar-bank-map  각 뱅크 끝에 디버깅용 슬롯 이름을 한 항목으로 저장합니다.
  --keep-variable <이름>  엔트리 이름으로 지정한 전역 값의 저장과 조회를 유지합니다. 반복 지정 가능.
  --entry            run 명령을 EntryJS로 돌립니다. 기본값은 Entropy입니다.
  --quality <배수>   run 명령 시 화질 배수 1 · 2 · 4 (Entropy 전용, 기본 1)
  --stage <가로x세로> run 명령 시 무대 크기 (Entropy 전용, 기본 480x270)
  --fps <값>         run 명령 시 틱 속도 (Entropy 전용, 기본은 작품이 정한 speed)
  --boost            --entry 실행기의 부스트 모드를 켭니다.
  --no-strict        느슨한 실행을 켭니다. 에러가 난 문장만 빼고 build/run을 계속하고,
                     '주의'를 경고로 올리지 않습니다. 기본값은 strict 입니다.
  --verify           decompile 이 결과를 다시 컴파일해 원본과 대조하며 다듬습니다(느립니다).
                     기본은 블록만 보고 정하는 규칙입니다. check 는 항상 대조합니다.
  --rounds <횟수>    .ent check 왕복 검사 횟수 (1~10, 기본 3)
  --report <파일>    .ent check의 원본 대조 결과를 JSON으로 저장합니다.
  --warnings         decompile 진단의 원본 위치·블록 ID와 대처 방법을 표시합니다.
                     기본 출력은 진단 개수만 요약합니다.
  --sizes            decompile 명령 시 모든 모양(costume)에 'size 가로 세로' 속성을 명시합니다.
                     (기본적으로 글상자를 제외한 모양 크기는 이미지 파일 자체의 크기를 따릅니다.)
  --keep-svg         decompile 명령 시 SVG 모양을 PNG로 대체하지 않고 원본 그대로 유지합니다.
  --no-assets        decompile 명령 시 이미지·소리 파일을 제외하고 모든 .etp 소스를 저장합니다.
  --local            download 명령 시 작품 JSON과 미디어를 받아 .ent를 직접 조립합니다.
                     미디어는 엔트리 CDN에서 받고, 서버에 없는 파일은 빼고 만듭니다. 기본값입니다.
  --server           download 명령 시 엔트리 서버가 만든 .ent를 받습니다.
`;

function parseArgs(argv: string[]) {
  // Use strict mode by default for CLI commands.
  const options: CliOptions = { assets: [], strict: true };
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-o" || arg === "--out") options.out = argv[++i];
    else if (arg === "--assets") options.assets.push(argv[++i]!);
    else if (arg === "--name") options.name = argv[++i];
    else if (arg === "--port") options.port = Number(argv[++i]);
    else if (arg === "--no-open") options.noOpen = true;
    else if (arg === "--no-reload") options.noReload = true;
    else if (arg === "--strip-ids") options.stripIds = true;
    else if (arg === "--optimize") options.optimize = true;
    else if (arg === "--scalar-banks") options.scalarBanks = true;
    else if (arg === "--scalar-bank-map" || arg === "--embed-scalar-bank-map") {
      const mode = arg === "--scalar-bank-map" ? true : "embedded";
      if (options.scalarBankMap && options.scalarBankMap !== mode) {
        return { options, rest, error: "--scalar-bank-map과 --embed-scalar-bank-map 중 하나만 지정하세요." };
      }
      options.scalarBankMap = mode;
    }
    else if (arg === "--keep-variable") {
      const name = argv[i + 1];
      if (!name || name.startsWith("-")) return { options, rest, error: "--keep-variable 뒤에 엔트리 변수 이름을 지정하세요." };
      (options.keepVariables ??= []).push(name);
      i += 1;
    }
    else if (arg === "--boost") options.boost = true;
    else if (arg === "--entry") options.entry = true;
    else if (arg === "--quality") options.quality = Number(argv[++i]);
    else if (arg === "--fps") options.fps = Number(argv[++i]);
    else if (arg === "--stage") {
      const [width, height] = String(argv[++i] ?? "").split(/[x×,]/);
      if (Number(width) && Number(height)) {
        options.stage = { width: Number(width), height: Number(height) };
      }
    }
    else if (arg === "--warnings") options.warnings = true;
    else if (arg === "--sizes") options.sizes = true;
    else if (arg === "--keep-svg") options.keepSvg = true;
    else if (arg === "--no-assets") options.noAssets = true;
    else if (arg === "--verify") options.verify = true;
    else if (arg === "--strict") options.strict = true;
    else if (arg === "--no-strict") options.strict = false;
    else if (arg === "--rounds") options.rounds = Number(argv[++i]);
    else if (arg === "--report") options.report = argv[++i];
    else rest.push(arg!);
  }
  return { options, rest };
}

async function runCheck(file: string, options: CliOptions = { assets: [] }): Promise<number> {
  if (path.extname(file).toLowerCase() === '.ent') return runEntCheck(file, options);
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("check", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    optimize: options.optimize,
    scalarBanks: options.scalarBanks, scalarBankMap: options.scalarBankMap,
    keepVariables: options.keepVariables,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.errors, "에러");
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");

  if (!result.ok) {
    out.outro(out.red(`${label}: 에러 ${result.errors.length}개`));
    return 1;
  }
  out.outro(`${out.green("OK")}  ${label}`);
  return 0;
}

async function runEntCheck(file: string, options: CliOptions): Promise<number> {
  const rounds = options.rounds ?? 3;
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 10) {
    console.error('--rounds 는 1부터 10 사이의 정수여야 합니다.');
    return 2;
  }
  const { decompileProject, findProjectEntry, readTar, compareEntryProjects, compareCode } = await import('@entropy/decompiler');
  const { verifyEntryProject } = await import('@entropy/compiler');
  out.begin('check', file);
  let entries: TarEntry[];
  try {
    entries = await readTar(fs.readFileSync(file));
  } catch (error) {
    out.log.error(`.ent 압축을 읽지 못했습니다: ${(error as Error).message}`);
    out.outro(out.red(`${path.basename(file)}: 올바른 Entry 작품인지 확인하세요.`));
    return 1;
  }
  const projectEntry = findProjectEntry(entries);
  if (!projectEntry) {
    console.error(`${path.basename(file)}: project.json 이 없는 .ent 파일입니다.`);
    return 1;
  }
  const decoder = new TextDecoder('utf-8');
  let project: RawEntity;
  try {
    project = JSON.parse(decoder.decode(projectEntry.data));
  } catch (error) {
    out.log.error(`project.json 을 읽지 못했습니다: ${(error as Error).message}`);
    out.outro(out.red(`${path.basename(file)}: project.json 이 손상됐습니다.`));
    return 1;
  }
  const originalProblems = verifyEntryProject(project as never, { references: false });
  if (originalProblems.length > 0) {
    // Old Entry releases have saved tolerable leftovers such as stale function
    // slots and duplicate nested block IDs. Report them, but judge the file by
    // the freshly compiled project that users will actually upload.
    out.log.warn(`원본 Entry 스키마 주의 ${originalProblems.length}개\n${originalProblems.join('\n')}`);
  }
  let previousSource: string | null = null;
  let decompileWarnings = 0;
  let decompileNotices = 0;
  const audits: Array<{ round: number; audit: import('@entropy/decompiler').ProjectAudit }> = [];
  const sourcePath = path.resolve(file.replace(/\.ent$/i, '.etp'));
  const virtualRoot = path.dirname(sourcePath);

  for (let round = 1; round <= rounds; round += 1) {
    let result: DecompileResult;
    try {
      result = decompileProject(project, entries, { inline: true, strict: options.strict, exact: 'verify' });
    } catch (error) {
      out.log.error(`${round}회차 되돌리기에 실패했습니다: ${(error as Error).message}`);
      out.outro(out.red(`${path.basename(file)}: 손상되거나 지원하지 않는 작품 구조입니다.`));
      return 1;
    }
    if (round === 1) {
      decompileWarnings = result.warnings.length;
      decompileNotices = result.notices.length;
      for (const diagnostic of result.diagnostics) {
        const write = diagnostic.severity === 'warning' ? out.log.warn : out.log.message;
        write(formatDecompileDiagnostic(diagnostic));
      }
    }
    if (previousSource !== null && result.source !== previousSource) {
      out.log.error(`${round}회차에 Entropy 소스가 다시 달라졌습니다. 반복 왕복 누적 변형 버그입니다.`);
      out.outro(out.red(`${path.basename(file)}: 왕복 안정성 실패`));
      return 1;
    }

    const files = new Map(result.assets.map((asset) => [
      path.resolve(virtualRoot, asset.path), asset.data,
    ]));
    const host = {
      resolve: (base: string, target: string) => path.resolve(base, target),
      isFile: (target: string) => files.has(target),
      readFile: (target: string) => files.get(target) ?? null,
      readText: (target: string) => files.has(target) ? decoder.decode(files.get(target)!) : null,
    };
    const compiled = compileProject(result.source, {
      path: sourcePath, assetDirs: [virtualRoot], host,
      strict: options.strict,
    });
    if (round === 1) {
      out.report(path.basename(file), compiled.errors, '에러');
      out.report(path.basename(file), compiled.warnings, '경고');
      out.report(path.basename(file), compiled.notices, '주의');
    }
    if (!compiled.project || compiled.errors.length > 0) {
      out.outro(out.red(`${path.basename(file)}: ${round}회차 재컴파일 실패`));
      return 1;
    }
    const problems = verifyEntryProject(compiled.project, { references: false, rawBlockIds: compiled.rawBlockIds });
    if (problems.length > 0) {
      out.log.error(`Entry 스키마 문제 ${problems.length}개\n${problems.join('\n')}`);
      out.outro(out.red(`${path.basename(file)}: ${round}회차 Entry 호환성 실패`));
      return 1;
    }

    const rebuiltEntries = compiled.assets.flatMap((asset) => {
      const data = files.get(asset.source);
      return data ? [{ name: asset.target, data }] : [];
    });
    const audit = compareEntryProjects(project, compiled.project, { beforeAssets: entries, afterAssets: rebuiltEntries });
    // Every block, parameter and statement list must come back exactly, not just equivalently.
    const exact = compareCode(project, compiled.project, { positions: true });
    for (const difference of exact.differences) {
      audit.counts.code += 1;
      if (audit.differences.length < 100) {
        audit.differences.push({ kind: 'code', path: `${difference.owner} #${difference.thread} ${difference.path}`, before: difference.reason, after: '' });
      } else audit.truncated = true;
    }
    audits.push({ round, audit });
    if (round === 1) {
      out.note(out.details(Object.entries(audit.counts).map(([kind, count]) => [kind, `${count}개`])), '원본 project.json 대조');
      for (const difference of audit.differences.slice(0, 12)) {
        out.log.warn(`[${difference.kind}] ${difference.path}\n${difference.before} → ${difference.after}`);
      }
      if (audit.unavailableAssets) out.log.warn(`자산 ${audit.unavailableAssets}쌍은 바이트가 없어 내용 보존을 확인하지 못했습니다.`);
    }
    entries = rebuiltEntries;
    project = compiled.project;
    previousSource = result.source;
  }

  if (options.report) {
    const reportPath = path.resolve(options.report);
    if (reportPath === path.resolve(file)) throw new Error('--report 출력은 입력 .ent와 다른 파일이어야 합니다.');
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(reportPath, JSON.stringify({ file, audits }, null, 2));
    out.log.info(`원본 대조 보고서: ${reportPath}`);
  }

  out.note(out.details([
    ['왕복 검사', `${rounds}회`],
    ['되돌리기 경고', `${decompileWarnings}개`],
    ['되돌리기 주의', `${decompileNotices}개`],
    ['원본 스키마 주의', `${originalProblems.length}개${originalProblems.length ? ' (왕복 결과에서 정리됨)' : ''}`],
    ['Entry 스키마', '문제 없음'],
  ]), '요약');
  const changes = audits.reduce((sum, { audit }) => sum + Object.values(audit.counts).reduce((a, b) => a + b, 0), 0);
  if (decompileWarnings > 0 || changes > 0) {
    out.outro(out.red(`${path.basename(file)}: 경고 또는 원본과의 차이가 있어 확인이 필요함 (전체 실행 동등성은 별도 검사)`));
    return 1;
  }
  out.outro(`${out.green('OK')}  ${path.basename(file)}`);
  return 0;
}

function assetDirsFor(file: string, options: CliOptions): string[] {
  return (options.assets?.length ?? 0) > 0
    ? options.assets.map((dir) => path.resolve(dir))
    : [path.dirname(path.resolve(file))];
}

function runAst(file: string): number {
  const source = fs.readFileSync(file, "utf-8");
  const result = parse(source);
  if (!result.ok) {
    out.report(path.basename(file), result.errors, "에러");
    return 1;
  }
  console.log(JSON.stringify(result.ast, null, 2));
  return 0;
}

async function runBuild(file: string, options: CliOptions): Promise<number> {
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("build", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    optimize: options.optimize,
    scalarBanks: options.scalarBanks, scalarBankMap: options.scalarBankMap,
    keepVariables: options.keepVariables,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");
  if (!result.ok) {
    out.report(label, result.errors, "에러");
    // Syntax errors leave no project to export, even in loose mode.
    if (options.strict || !result.project) {
      out.outro(
        out.red(
          `${label}: 에러 ${result.errors.length}개로 인해 내보낼 수 없습니다.`,
        ),
      );
      return 1;
    }
    out.log.warn(
      `에러 ${result.errors.length}개가 난 문장을 빼고 내보냅니다. `
        + `--no-strict 를 썼기 때문에 계속 진행합니다.`,
    );
  }

  const outPath = options.out ?? `${file.replace(/\.etp$/, "")}.ent`;
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });

  const asJson = outPath.endsWith(".json");
  // Default block fields (x/y 0, movable null, empty statements, ...) are most of the JSON;
  // Entry fills them from the block schema, so the saved project leaves them out.
  const compact = compactLargeProject(result.project, 0).project;
  // Entry also gives blocks fresh ids, but its 4-character ids collide in large projects (about 40
  // duplicates in 12,000 blocks), which the editor's undo and drag look up by id; so this is opt-in.
  const saved = options.stripIds ? stripBlockIds(compact) : compact;
  const spin = out.working(
    asJson ? "작품 내보내는 중" : "작품 묶는 중",
  );
  try {
    fs.writeFileSync(
      outPath,
      asJson
        ? JSON.stringify(saved, null, 2)
        : await makeEntryBundle(saved!, result.assets),
    );
  } catch (error) {
    spin.fail(`내보내지 못했습니다: ${(error as Error).message}`);
    out.outro(out.red(`${label}: 실패`));
    return 1;
  }
  spin.done(asJson ? "파일 쓰기" : "묶기 · 파일 쓰기");

  const project = result.project!;
  const blocks = project.objects.reduce(
    (sum: number, o) => sum + countBlocks(parseEntryBlockData(o.script)),
    0,
  );
  out.note(
    out.details([
      ["장면", String(project.scenes.length)],
      ["오브젝트", String(project.objects.length)],
      ["변수", String(project.variables.length)],
      ["신호", String(project.messages.length)],
      ["함수", String(project.functions.length)],
      ["블록", String(blocks)],
    ]),
    "요약",
  );
  out.outro(`${out.green("완료")}  ${label} ${out.dim("->")} ${outPath}`);
  return 0;
}

function openServer(
  file: string,
  options: CliOptions,
  result: { project: EntryProject | null; assets: AssetFile[]; sourceMap?: SourceMap },
  reload: boolean,
): Promise<RunningServer> {
  const assetDirs = assetDirsFor(file, options);
  const shared = {
    project: result.project!,
    assets: result.assets,
    assetDirs,
    name: result.project!.name,
    port: options.port,
    reload,
    sourceMap: result.sourceMap,
    boost: options.boost,
  };
  if (options.entry) {
    return serveProject({ ...shared, cwd: path.dirname(path.resolve(file)) });
  }
  return serveVm({
    ...shared,
    quality: options.quality,
    fps: options.fps,
    stageWidth: options.stage?.width,
    stageHeight: options.stage?.height,
  });
}

async function runProject(
  file: string,
  options: CliOptions,
): Promise<number | null> {
  const source = fs.readFileSync(file, "utf-8");
  const label = path.basename(file);
  const assetDirs = assetDirsFor(file, options);

  out.begin("run", file);
  const result = compileProject(source, {
    path: file,
    assetDirs,
    name: options.name,
    strict: options.strict,
    optimize: options.optimize,
    scalarBanks: options.scalarBanks, scalarBankMap: options.scalarBankMap,
    keepVariables: options.keepVariables,
    cache: options.cache,
    onPhase: out.step,
  });
  out.report(label, result.warnings, "경고");
  out.report(label, result.notices, "주의");
  if (!result.ok) {
    out.report(label, result.errors, "에러");
    if (options.strict || !result.project) {
      out.outro(
        out.red(
          `${label}: 에러 ${result.errors.length}개로 인해 실행할 수 없습니다.`,
        ),
      );
      return 1;
    }
    out.log.warn(
      `에러 ${result.errors.length}개가 난 문장을 빼고 실행합니다. `
        + `--no-strict 를 썼기 때문에 계속 진행합니다.`,
    );
  }

  const reload = !options.noReload;
  const spin = out.working("서버 여는 중");
  const server = await openServer(file, options, result, reload);

  spin.done("서버 준비");

  const rows: Array<[string, string]> = [
    ["주소", out.cyan(server.url)],
    ["실행기", server.runtime],
    [
      "새로고침",
      reload ? "켜짐  " + out.dim("--no-reload 로 끌 수 있습니다") : "꺼짐",
    ],
  ];
  // Only Entry changes renderers with boost; Entropy always uses WebGL.
  if (options.boost && options.entry) {
    rows.push(["부스트", "켜짐  " + out.dim("WebGL 렌더러")]);
  }
  out.note(out.details(rows), "실행 중");

  out.outro(out.dim("Ctrl+C 로 끕니다."));
  if (!options.noOpen) openBrowser(server.url);

  const stopWatching = reload
    ? watchAndReload(file, options, assetDirs, label, server)
    : null;

  process.on("SIGINT", () => {
    stopWatching?.();
    // Force exit if open sockets prevent the server from closing.
    const forceExit = setTimeout(() => process.exit(0), 2000);
    forceExit.unref();
    server.close().then(() => process.exit(0));
  });
  return null;
}

// Reuse the compile cache so only changed files are parsed again.
function watchAndReload(
  file: string,
  options: CliOptions,
  assetDirs: string[],
  label: string,
  server: RunningServer,
) {
  const watchDirs = new Set([path.dirname(path.resolve(file)), ...assetDirs]);
  const cache = options.cache ?? createCompileCache();
  let timer: NodeJS.Timeout | null = null;

  const rebuild = () => {
    try {
      const source = fs.readFileSync(file, "utf-8");
      const before = cache.parsed;
      const started = Date.now();
      const result = compileProject(source, {
        path: file,
        assetDirs,
        name: options.name,
        strict: options.strict,
        optimize: options.optimize,
        scalarBanks: options.scalarBanks, scalarBankMap: options.scalarBankMap,
        keepVariables: options.keepVariables,
        cache,
      });
      out.report(label, result.warnings, "경고");
      out.report(label, result.notices, "주의");
      if (!result.ok) {
        out.report(label, result.errors, "에러");
        if (options.strict || !result.project) {
          out.log.warn("다시 불러오기 실패 — 이전 버전을 계속 보여줍니다.");
          return;
        }
        out.log.warn(
          `에러 ${result.errors.length}개가 난 문장을 빼고 반영합니다.`,
        );
      }
      server.update({
        project: result.project!,
        assets: result.assets,
        sourceMap: result.sourceMap,
      });
      const parsed = cache.parsed - before;
      out.log.success(
        `${out.green("다시 불러왔습니다")}  ` +
          out.dim(`파일 ${parsed}개 · ${out.duration(Date.now() - started)}`),
      );
    } catch (error) {
      out.log.error(`다시 불러오기 실패 — ${(error as Error).message}`);
    }
  };

  const onChange = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(rebuild, 150);
  };

  // Object fragments need a recursive watch because they live in subfolders.
  const watchers: fs.FSWatcher[] = [];
  for (const dir of watchDirs) {
    try {
      watchers.push(fs.watch(dir, { recursive: true }, onChange));
    } catch {
      try {
        watchers.push(fs.watch(dir, onChange));
      } catch {
        // Missing or unwatched folders should not stop the server.
      }
    }
  }
  return () => {
    if (timer) clearTimeout(timer);
    watchers.forEach((watcher) => watcher.close());
  };
}

function openBrowser(url: string) {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "start"
        : "xdg-open";
  try {
    const child = spawn(command, [url], {
      stdio: "ignore",
      detached: true,
      shell: process.platform === "win32",
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // The printed URL still works if opening the browser fails.
  }
}

function countBlocks(node: any): number {
  if (Array.isArray(node))
    return node.reduce((sum, item) => sum + countBlocks(item), 0);
  if (!node || typeof node !== "object" || !node.type) return 0;
  return (
    1 + countBlocks(node.params ?? []) + countBlocks(node.statements ?? [])
  );
}

// Decompile notes also appear in the source; expand the full list only on request.
function formatDecompileDiagnostic(item: DecompileDiagnostic): string {
  const at = item.path ? `${item.path}${item.blockId ? ` (block ${item.blockId})` : ''}: ` : '';
  return `[${item.code}] ${at}${item.message}${item.help ? `\n도움말: ${item.help}` : ''}`;
}

function showDecompileNotes(
  warnings: string[],
  notices: string[],
  options: CliOptions,
  diagnostics: DecompileDiagnostic[],
) {
  if (warnings.length + notices.length === 0) return;
  if (!options.warnings) {
    out.log.info(out.dim("--warnings 를 붙이면 모든 경고와 주의를 볼 수 있습니다."));
    return;
  }
  const listOf = (items: string[], paint: (text: unknown) => string) => {
    const shown = items.slice(0, 20);
    const more = items.length - shown.length;
    return [...shown.map(paint), ...(more > 0 ? [out.dim(`… 외 ${more}개`)] : [])]
      .join("\n");
  };
  if (warnings.length > 0) out.log.warn(listOf(diagnostics.filter(item => item.severity === 'warning').map(formatDecompileDiagnostic), String));
  if (notices.length > 0) {
    out.log.message(listOf(diagnostics.filter(item => item.severity === 'notice').map(formatDecompileDiagnostic), out.grey), { symbol: out.dim("·") });
  }
}

async function runDecompile(
  file: string,
  options: CliOptions,
): Promise<number> {
  const { decompileEnt } = await import("@entropy/decompiler");
  const label = path.basename(file);
  const bytes = fs.readFileSync(file);

  out.begin("decompile", file);
  const reading = out.working("작품 읽는 중");
  let result;
  try {
    result = await decompileEnt(bytes, {
      // Without image bytes the saved dimensions are the only size information.
      sizes: options.sizes || options.noAssets,
      keepSvg: options.keepSvg,
      strict: options.strict,
      exact: options.verify ? 'verify' : undefined,
    });
  } catch (error) {
    reading.fail(`되돌리기 실패 — ${(error as Error).message}`);
    out.outro(out.red(`${label}: 실패`));
    return 1;
  }
  reading.done("작품 읽기");

  const outDir = options.out ?? `${file.replace(/\.ent$/i, "")}_entropy`;
  const writing = out.working(options.noAssets ? "소스 쓰는 중" : "소스와 에셋 쓰는 중");
  fs.mkdirSync(outDir, { recursive: true });
  const mainFile = path.join(outDir, "entry.etp");
  fs.writeFileSync(mainFile, result.source);
  const media = options.noAssets ? [] : result.assets;
  for (const asset of [...result.files, ...media]) {
    const target = path.join(outDir, asset.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, asset.data);
  }
  writing.done("파일 쓰기");

  const rows: Array<[string, string]> = [
    ["소스 파일", `${result.files.length + 1}개`],
    ["모양 · 소리", options.noAssets ? "제외" : `${media.length}개`],
  ];
  if (result.warnings.length > 0) {
    rows.push(["경고", out.yellow(`${result.warnings.length}개`)]);
  }
  if (result.notices.length > 0) {
    rows.push(["주의", out.grey(`${result.notices.length}개`)]);
  }
  out.note(out.details(rows), "요약");

  showDecompileNotes(result.warnings, result.notices, options, result.diagnostics);

  if (!options.noAssets) try {
    const recheck = compileProject(result.source, {
      path: mainFile,
      assetDirs: [outDir],
      strict: options.strict,
    });
    if (recheck.ok)
      out.log.success("되돌린 소스가 다시 정상적으로 컴파일됩니다.");
    else {
      out.log.warn(
        `되돌린 소스에 아직 컴파일 에러가 ${recheck.errors.length}개 있습니다.\n` +
          out.dim(`entropy check ${mainFile}`),
      );
    }
  } catch {
    // Recompilation is advisory; keep the output even if it fails.
  }

  out.outro(`${out.green("완료")}  ${label} ${out.dim("->")} ${mainFile}`);
  return 0;
}

async function main(argv: string[]): Promise<number | null> {
  const { options, rest, error } = parseArgs(argv);
  if (error) {
    console.error(error);
    return 2;
  }
  if (rest[0] === "download") {
    const args = rest.slice(1);
    const modes = args.filter(arg => arg === "--server" || arg === "--local");
    const inputs = args.filter(arg => arg !== "--server" && arg !== "--local");
    const input = inputs[0];
    if (modes.length > 1 || inputs.length !== 1 || !input || (input.startsWith("-") && input !== "-")) {
      console.error("사용법: entropy download <작품 주소|ID|요청.json|-> [--server|--local] [-o 파일.ent]");
      return 2;
    }
    const { runDownload } = await import("./src/download.ts");
    return runDownload(input, options.out, modes[0] === "--server" ? "server" : "local");
  }
  if (rest[0] === "upload") {
    const inputs: string[] = [];
    const targets: string[] = [];
    let projectId: string | undefined;
    let mp3 = false;
    let verificationCache: false | undefined;
    for (let i = 1; i < rest.length; i++) {
      const arg = rest[i]!;
      if (arg === "--create-new-project" || arg === "--only-raw-assets") targets.push(arg);
      else if (arg === "--project-id") { targets.push(arg); projectId = rest[++i]; }
      else if (arg === "--mp3") mp3 = true;
      else if (arg === "--recheck-assets") verificationCache = false;
      else if (arg.startsWith("-")) { console.error(`알 수 없는 옵션: ${arg}\n\n${UPLOAD_USAGE}`); return 2; }
      else inputs.push(arg);
    }
    const id = projectId && /([a-f0-9]{24})\/?(?:[?#].*)?$/i.exec(projectId)?.[1];
    if (!inputs.length || targets.length !== 1 || (projectId !== undefined && !id)) {
      console.error(targets.length > 1 ? `올릴 곳은 하나만 고르세요.\n\n${UPLOAD_USAGE}` : UPLOAD_USAGE);
      return 2;
    }
    const { runUpload, sourceFromEnt } = await import("./src/upload.ts");
    let source: string[] | Awaited<ReturnType<typeof sourceFromEnt>> = inputs;
    const etp = inputs.filter(input => input.toLowerCase().endsWith(".etp"));
    if (etp.length) {
      if (inputs.length > 1) { console.error("작품 파일(.ent, .json, .etp)은 하나만, 다른 파일 없이 올릴 수 있습니다."); return 2; }
      // Compile the way `build` does, then upload the .ent it would write.
      const file = etp[0]!;
      const label = path.basename(file);
      const result = compileProject(fs.readFileSync(file, "utf-8"), {
        path: file, assetDirs: assetDirsFor(file, options), name: options.name, strict: options.strict,
        optimize: options.optimize, scalarBanks: options.scalarBanks, scalarBankMap: options.scalarBankMap, keepVariables: options.keepVariables,
      });
      out.report(label, result.warnings, "경고");
      if (!result.ok || !result.project) {
        out.report(label, result.errors, "에러");
        console.error(`${label}: 에러 ${result.errors.length}개로 인해 올리지 않았습니다.`);
        return 1;
      }
      source = await sourceFromEnt(await makeEntryBundle(compactLargeProject(result.project, 0).project!, result.assets));
    }
    return runUpload(source, {
      target: targets[0] === "--create-new-project" ? { kind: "new-project" }
        : targets[0] === "--only-raw-assets" ? { kind: "files-only" }
        : { kind: "project", id: id! },
      mp3,
      verificationCache,
      out: options.out,
    });
  }
  // Share one parse cache across input files and watch rebuilds.
  options.cache = createCompileCache();
  const [first, ...others] = rest;
  const commands: Record<
    string,
    (
      file: string,
      options: CliOptions,
    ) => number | null | Promise<number | null>
  > = {
    check: runCheck,
    build: runBuild,
    run: runProject,
    ast: runAst,
    decompile: runDecompile,
  };

  const command = first && commands[first] ? first : "check";
  const files = first && commands[first] ? others : rest;

  if (files.length === 0) {
    console.error(USAGE);
    process.exit(2);
  }

  for (const file of files) {
    const ext = path.extname(file).toLowerCase();
    if (command !== "decompile" && command !== "check" && ext === ".ent") {
      console.error(
        `${path.basename(file)}: .ent 파일을 바로 실행하거나 확인할 수 없습니다.` +
          ` 'decompile ${file}' 명령어로 Entropy 소스로 변환하세요.`,
      );
      process.exit(2);
    }
    if (command === "decompile" && ext === ".etp") {
      console.error(
        `${path.basename(file)}: decompile 명령어는 .ent 파일을 인수로 받습니다.` +
          " Entropy 소스를 엔트리 작품으로 만들려면 build 명령어를 사용하세요.",
      );
      process.exit(2);
    }
  }

  let failed = 0;
  let keepAlive = false;
  for (const file of files) {
    const code = await commands[command]!(file, options);
    if (code === null) keepAlive = true;
    else failed = Math.max(failed, code);
  }
  if (!keepAlive) process.exit(failed);
  return null;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  void main(process.argv.slice(2)).then(code => { if (code !== null) process.exitCode = code; });
}
