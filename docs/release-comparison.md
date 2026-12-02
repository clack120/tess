# 릴리즈 유저스크립트 비교

`scripts/benchmark-releases.mjs`는 두 릴리즈의 `entropy.user.js` 파일을 실제로 실행해 같은 `.ent` 작품을 비교합니다. 유저스크립트가 엔트리 플레이어 iframe을 교체하도록 만들고, 작품 GraphQL 응답과 에셋은 지정한 `.ent`에서 고정합니다. 글꼴은 `build/entropy-offline.html`의 임베디드 글꼴을 두 실행에 똑같이 사용합니다. 엔트리 외부 네트워크와 클라우드는 연결하지 않습니다. 실서비스의 네트워크·클라우드 성능은 이 비교에 포함되지 않습니다.

```sh
bun run build:offline
bun scripts/benchmark-releases.mjs \
  --old /private/previous/entropy.user.js --new /private/current/entropy.user.js \
  --project /private/work.ent --out .handoff/release-comparison.jsonl \
  --screens .handoff/release-comparison-screens --runs 3 --warmup 3 --seconds 5 --boost off \
  --checkpoint-frames 120 \
  --chromium /path/to/chrome
```

기본값은 headless Chromium과 SwiftShader, 1280×900 viewport입니다. 실행마다 새 브라우저 컨텍스트와 고정 난수 시드를 사용하며 순서를 번갈아 바꿉니다. `--scene 장면이름`을 추가하면 해당 장면에 도착한 뒤 측정합니다. 현재 클릭이나 키 입력을 재생하지 않으므로 시작 장면이나 자동 진입하는 장면만 비교합니다.

`--boost off` 또는 `--boost on`은 작품을 시작하기 전에 두 유저스크립트의 부스트 설정을 지정하고 UI와 VM의 값이 일치하는지 확인합니다. 생략하거나 `--boost default`를 지정하면 각 유저스크립트의 기본 설정을 사용하되, 측정된 두 버전의 값이 다르면 실패로 기록합니다. 작품이 부스트 설정에 따라 다른 장면을 보여줄 수 있으므로 작품에 맞게 지정하세요. `boostMode`는 요청한 설정, `boostOn`은 측정 시작 시 VM 값, `boostChanged`는 측정 중 프레임에서 값 변경을 관찰했는지를 기록합니다. 프레임 사이의 일시적인 변경은 놓칠 수 있습니다. 설정 확인이 불가능하거나 요청한 값과 다르거나 측정 중 변경되면 실패합니다. 설정이 없는 기존 기록은 기본 설정으로 취급해 파일을 보존하지만 실제 부스트 값이 기록되지 않은 성공 표본은 재개 시 다시 측정합니다. 설정을 바꾸려면 새 출력 파일을 사용하세요.

`--checkpoint-frames 120`은 시작 직후 정확히 120틱에서 양쪽을 일시정지해 스크린샷과 변수·복제본 상태의 해시를 기록한 뒤 재개합니다. 타이머·외부 입력을 사용하는 작품에서는 같은 틱도 같은 시간이 아닐 수 있습니다. 생략하면 이 고정 틱 비교를 수행하지 않습니다.

각 실행은 종료 즉시 비공개 JSONL에 저장됩니다. 실패한 실행은 같은 설정으로 재실행하면 다시 시도하며, 성공한 실행은 건너뜁니다. 작품·스크립트·글꼴 해시, 프로파일 옵션, 측정 조건이나 Chromium 버전이 달라지면 다른 출력 파일을 사용하세요. 끊긴 마지막 줄은 별도 `.partial-*` 파일로 보존합니다. 화면 폴더는 소유자만 접근할 수 있어야 하며, 각 시도의 시작 전·측정 후 PNG는 서로 덮어쓰지 않습니다. 작품 내용이 화면과 파일 해시에 남으므로 이 파일들을 비공개로 취급하세요.

`readyMs`는 정지 화면 준비까지의 시간이며, `rafFrames`, `medianFrameMs`, `p95FrameMs`, `frames`는 예열 후 표본입니다. `cdpSeconds`는 메인 스레드 작업 시간, `processCpuSeconds`는 측정 전후에 유지된 Chromium 프로세스의 CPU 시간입니다. GPU 프로세스의 CPU 시간은 GPU 실행 시간이 아닙니다. 프레임 표본 부족, 오류, 미구현 블록, 에셋 누락, 관찰된 장면 변경은 실패로 기록합니다. 같은 반복의 다른 버전과 장면 ID·무대 크기·시작 전 화면 또는 고정 틱의 화면·상태가 다르면 나중 결과도 실패로 표시합니다. 고정 틱 비교를 생략한 경우 `qualityStatus`는 `not_checked`이며 측정 후 화면 차이는 `endScreenDiff`에 관측값으로만 기록합니다. 실행 속도 차이로 서로 다른 프레임일 수 있으므로 해시 차이만으로 호환성 오류를 단정하지 마세요. 고정 틱 비교를 해도 한 시점의 일치가 이후 모든 동작의 일치를 보장하지는 않습니다. 두 프레임 사이의 일시적인 장면 변경은 놓칠 수 있습니다.

한 작품의 시작 장면이나 60Hz에 제한된 프레임 간격만으로 모든 작품의 성능을 일반화하지 마세요. 동일 조건에서 여러 작품과 반복을 살피고, 실제 하드웨어 가속 환경은 별도로 확인하세요.

`--profile`은 Chromium CPU 표본을 수집해 알려진 런타임 함수와 그 외 함수를 묶어 `cpuProfile`에 기록합니다. 작품 이름이나 사용자 함수 이름, URL은 기록하지 않습니다. 계측 자체의 비용이 있으므로 일반 성능 측정과 별도 결과 파일을 사용하세요.
