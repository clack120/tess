# Entropy — VS Code 문법 강조

`.etp`의 선언, 명령, 내장 함수, 상태 값, 오브젝트 속성을 구분해 표시합니다. 들여쓰기는 공백 두 칸이 기본입니다.

## 설치

저장소 루트에서 VSIX를 만들어 설치합니다. Bash 예제입니다.

```bash
vscode_package_dir="$(mktemp -d)"
cp -R editors/vscode/{package.json,README.md,language-configuration.json,syntaxes} LICENSE "$vscode_package_dir/"
(
  cd "$vscode_package_dir"
  bunx --package @vscode/vsce vsce package --no-dependencies --allow-missing-repository --out entropy.vsix
)
code --install-extension "$vscode_package_dir/entropy.vsix"
```

### 확인

`.etp` 파일을 열면 상태 표시줄에 **Entropy**가 표시됩니다.

## 문법과 언어 설정 다시 만들기

파서의 키워드나 `@entropy/core`의 내장 함수·상태 값·색 이름을 바꾸면 다시 생성하세요.

```bash
bun run build:grammar
```

`bun run test`에서 문법 파일이 최신인지 확인합니다.
