# Entropy

[Entropy](./tutorial.md) 는 엔트리(playentry.org) 작품으로 변환되는 텍스트 프로그래밍 언어입니다.

```bash
git clone https://github.com/clack120/tess.git
cd tess
bun install
bun entropy check examples/all_blocks.etp
bun entropy run   examples/all_blocks.etp
bun entropy build examples/all_blocks.etp -o blocks.ent
```

## Entry 호환성 확인

`build` 결과는 Entropy 확장 없이 Entry의 **불러오기 → 오프라인 작품 불러오기**로 실행할 수 있는 표준 `.ent`입니다.

WebP 그림과 Ogg 소리는 원본 바이트를 유지한 채 `.ent`의 `.png`, `.mp3` 경로에 담깁니다. `upload --mp3`를 지정하면 소리를 MP3로 변환합니다.

기존 작품을 편집하려면 디컴파일한 `entry.etp`부터 여세요. 전역 선언·함수·장면·오브젝트는 `use`로 연결된 별도 `.etp` 파일로 나뉩니다.

```bash
bun entropy decompile work.ent -o work
bun entropy build work/entry.etp -o edited.ent

# 이미지·소리 없이 코드만 살펴보기
bun entropy decompile work.ent -o source --no-assets
```

큰 작품을 컴파일할 때는 Entry의 기본 블록 속성을 생략해 저장 JSON이 불필요하게 커지는 것을 줄입니다. 변수·리스트 데이터와 블록 ID는 유지합니다.

작품에 따라 두 컴파일 옵션을 따로 켜거나 함께 쓸 수 있습니다.

```bash
bun entropy build work/entry.etp --optimize --scalar-banks -o work.ent
```

- `--optimize`는 읽기 전용 숨김 전역 변수의 정수·불리언 값과 읽기 전용 리스트의 확정 항목을 상수로 바꿉니다. 같은 실행 구간의 대입값을 전파하고 안전한 정수 연산을 계산합니다. 도달할 수 없는 코드와 참조가 없는 숨김 전역 변수·리스트를 제거합니다. 일반 블록(`@entry`)이 있는 작품에서는 미사용 코드·데이터 제거와 전역 변수·리스트 분석을 생략합니다.
- `--scalar-banks`는 숨김 전역 스칼라의 정적 읽기와 대입을 리스트 슬롯 접근으로 바꿉니다. 기존 리스트 뒤에 뱅크를 추가하며 뱅크당 최대 1,024개를 저장합니다. 표시·저장·클라우드·실시간 값, 오브젝트·함수 지역 변수, 슬라이더, Entry 고유의 `+=` 블록이 참조하는 값은 원래 변수로 남습니다. 최적화된 작품을 디컴파일하면 생성된 리스트와 슬롯 접근이 소스로 나옵니다.
- `--scalar-bank-map`은 `--scalar-banks`를 켜고 로컬 `.ent`의 `project.json` 또는 빌드한 JSON에 `entropyScalarMap`을 추가합니다. 예를 들어 `{"[Entropy] scalar bank 1":"날짜\n점수"}`에서 점수는 첫 뱅크의 2번 항목입니다. 디버거에서는 `@entropy/compiler`의 `scalarBankNames(project, bank.name)?.[slot - 1]`로 엔트리 표시 이름을 읽습니다. 디컴파일한 소스의 `project:` 안에 `scalar_bank_map`으로 보존됩니다. 배포용으로 다시 빌드할 때는 원본 소스에서 이 옵션을 빼세요. 서버 저장이나 엔트리 편집기에서 다시 저장하면 이 사용자 정의 필드가 사라질 수 있습니다.
- 서버 저장용 디버그 빌드는 `bun entropy build entry.etp --optimize --embed-scalar-bank-map -o debug.ent`로 만듭니다. 뱅크 이름 끝에 ` [map]`을 붙이고 마지막 칸에 `Entropy:slots:2:<개수>:<체크섬>:<이름들>`을 저장합니다. 디버거는 `scalarBankNames`의 반환값이 있을 때만 마지막 칸을 매핑으로 처리하세요. 표시가 없거나 뱅크 이름·개수·체크섬이 맞지 않으면 `undefined`를 반환합니다. 구형 `Entropy:slots:1:`은 원본에서 다시 빌드하세요. 기존 값의 인덱스는 유지되며 값 개수는 리스트 길이에서 1을 뺀 값입니다. 변수 이름이 작품에 포함되므로 배포용은 원본에서 `--scalar-banks`만 사용하세요.
- 디버거 등 외부 도구에서 이름으로 접근하는 숨김 전역 값은 `--keep-variable "엔트리 이름"`으로 지정하세요. 두 최적화 모두 해당 값의 선언과 읽기·대입 블록을 보존합니다. 여러 이름은 옵션을 반복해서 지정합니다.

CLI의 `check`·`build`·`run`에서 `.etp`를 컴파일할 때 같은 옵션을 사용할 수 있습니다.

```bash
# .ent → .etp → .ent 왕복과 Entry 블록 스키마를 기본 3회 검사
bun entropy check blocks.ent

# 필요하면 왕복 횟수를 1~10회로 조정
bun entropy check blocks.ent --rounds 6

# 첫 변환에서 달라진 데이터·코드·메타데이터까지 기록
bun entropy check blocks.ent --report roundtrip.json

# 컴파일 결과를 실제 EntryJS 실행기로 확인
bun entropy run examples/all_blocks.etp --entry
```

되돌리기 경고나 원본과의 차이가 있으면 왕복 검사는 실패합니다. 원본 대조와 소스 안정성은 실제 실행 동등성과 구분합니다.

공개 작품은 `bun entropy download <작품 URL|ID> -o work.ent`로 받습니다. 작품 JSON과 미디어를 받아 직접 조립하며, `--server`를 지정하면 엔트리 서버가 만든 파일을 받습니다. `.ent`를 엔트리에 올리는 `bun entropy upload`는 [확장 README](packages/extension/README.md)를 보세요.

텍스트·숫자 AI 학습 모델이 있는 작품은 `--local`로 저장하면 모델 파일도 함께 담습니다. 엔트리 서버에서 만든 `.ent`에는 모델이 없을 수 있으므로, 오프라인 실행에 사용할 때는 로컬 저장본을 쓰세요.

## 실행기와 확장

- `bun run entropy-vm run <작품.ent|작품.etp>` 는 Entropy 실행기로 작품을 띄웁니다.
- [`packages/extension`](./packages/extension/README.md) 은 playentry.org 작품 페이지의 실행기를 Entropy로 바꾸는 브라우저 확장입니다. 작품의 원래 블록을 그대로 실행합니다.
- WebGL을 사용할 수 없으면 Canvas 2D로 자동 전환합니다. Canvas 2D에서는 오브젝트나 펜 획이 많은 작품과 색상 효과가 느려질 수 있습니다.
- `bun run build:offline`으로 만든 `build/entropy-offline.html`은 서버나 인터넷 없이 `.ent` 파일을 실행합니다. 파일을 화면에 놓거나 선택하면 실행되며, 우클릭 메뉴에서 정지·실행·일시정지·디버그를 선택할 수 있습니다. 처음 빌드할 때 엔트리 글꼴을 받아 `build/offline-fonts/`에 보관합니다. 작품에 빠진 그림·소리, 온라인 API와 하드웨어 기능은 사용할 수 없습니다. 공유 변수와 저장 기능은 브라우저의 로컬 저장소를 사용합니다.
  주소에 `?username=아이디&nickname=별명`을 붙이면 작품의 사용자 아이디와 닉네임 블록에 해당 값이 전달됩니다. 빠진 항목은 게스트 값인 공백 한 칸으로 표시됩니다.

## EntryJS 배포 변경 확인

GitHub Actions의 `Check EntryJS deployment`는 매일 03:23 UTC에 실제 서비스의 `entry.min.js`를 내려받아 [기준 SHA-256](.github/entryjs-baseline.json)과 비교합니다. 바뀌면 기준·직전·현재 해시, 기준 기록 당시와 현재의 `@entrylabs/entry` lockfile 버전이 담긴 이슈를 만들고 저장소 소유자에게 할당합니다. 이슈가 마지막 관찰 상태를 기록하므로 같은 배포에는 반복 알림을 보내지 않고 이전 해시로 돌아가거나 재배포된 경우에도 새 이슈를 만듭니다. 알림 전달 방식은 GitHub 계정의 알림 설정을 따릅니다.

이 검사는 해당 JS 파일만 감시합니다. 앱의 다른 청크·리소스나 동작 변경은 확인하지 않으며, 서비스 배포 파일이 기록된 npm 버전과 일치한다는 보장도 없습니다. 다운로드나 GitHub API가 실패하면 변경으로 처리하지 않고 Actions 작업을 실패시킵니다.

변경 내용을 확인하고 새 배포를 기준으로 삼으려면 다음을 실행하고, 생성된 기준 파일을 검토한 뒤 커밋하세요.

```bash
node scripts/check-entryjs-deployment.mjs --update-baseline
```

기준은 자동 갱신되지 않습니다. 감지 이슈 본문의 `entryjs-deployment-v3` 마커는 마지막 관찰 상태이므로 지우거나 수정하지 마세요. 검사가 실행되는 사이에 바뀌었다가 원래대로 돌아온 배포는 감지할 수 없습니다. 예약 감시는 이 워크플로와 기준 파일이 GitHub 기본 브랜치에 반영되고 Actions와 Issues가 활성화된 뒤에 작동합니다. Actions 화면에서 수동으로도 실행할 수 있습니다.

## 편집기

- [VS Code](./editors/vscode/README.md)에서 ETP 문법 강조, 괄호 짝 맞추기, 블록 들여쓰기를 쓸 수 있습니다.
- [Zed](./editors/zed/README.md)에서는 같은 문법 지원에 더해 선언 목록에서 함수와 오브젝트로 이동할 수 있습니다.

## 라이선스

Entropy 는 [GNU AGPL v3](./LICENSE)(3.0 이후 버전)로 배포합니다.

업스트림 프로젝트에서는 이 포크의 변경분을 [MIT No Attribution (MIT-0)](./LICENSE-MIT-0)에 따라 사용할 수 있습니다. 제3자 코드에는 해당 코드의 라이선스가 적용됩니다.

Based on Tess by ddtt786 — https://github.com/ddtt786/tess (MIT License). Tess 에서 온 부분의 MIT 고지는 [LICENSE-TESS](./LICENSE-TESS)에 있습니다.
