# Entropy for Zed

`.etp` 파일에 문법 강조, 들여쓰기, 괄호 짝 맞추기를 적용합니다. 개요에서 함수, 장면, 오브젝트, 이벤트, 테이블, 변수, 리스트 선언으로 이동할 수 있습니다.

## 빌드

저장소 루트에서 Bun과 Tree-sitter CLI 0.25 이상으로 빌드합니다. WebAssembly 컴파일에는 WASI SDK를 사용합니다. 직접 설치한 SDK 경로는 `WASI_SDK_PATH`로 지정할 수 있습니다.

```bash
bun run build:zed
```

출력 폴더는 `editors/zed/dist`입니다. 디컴파일한 파일도 함께 검사하려면 인자로 넘깁니다.

```bash
bun run build:zed work/entry.etp work/func.etp
```

## 로컬 설치

Zed 데이터 폴더의 `extensions/installed/entropy`에 `dist`의 내용을 복사하고 Zed를 다시 여세요. 기본 Linux 프로필에서는 다음 경로를 사용합니다.

```bash
zed_extensions="${XDG_DATA_HOME:-$HOME/.local/share}/zed/extensions/installed"
mkdir -p "$zed_extensions/entropy"
cp -R editors/zed/dist/. "$zed_extensions/entropy/"
```

`--user-data-dir`를 쓴다면 해당 프로필에서 같은 상대 경로를 사용합니다. `.etp` 파일을 열면 언어 이름이 **Entropy**로 표시됩니다.
