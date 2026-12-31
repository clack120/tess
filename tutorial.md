# Entropy 언어 가이드

Entropy는 엔트리(playentry.org)의 블록 코드를 텍스트로 작성하기 위한 프로그래밍 언어입니다.
이 문서는 Entropy로 작품을 만드는 방법을 다룹니다.

_(설치 및 실행 방법은 [README.md](./README.md)를 참고하세요.)_

Entry에서 함수 지역변수 대입 블록을 값 자리에 넣은 작품은 `set_local_value(지역변수, 값)`으로 옮깁니다. 이 식은 지역변수를 바꾸고 값은 반환하지 않습니다.

군집 모델의 저장된 중심점을 사용해 `ai_cluster(숫자1, 숫자2)`로 군집 번호를 예측합니다. 입력은 1~6개이며 번호는 1부터 시작합니다. `ai_cluster_count()`는 설정된 군집 수, `ai_cluster_centroid(번호, 속성번호)`는 중심값을 읽습니다. `ai_cluster_set_k(수)`와 `ai_cluster_set_initial("kmpp")`는 학습 옵션을 변경합니다. 재학습은 아직 지원하지 않습니다.

엔트리 작품을 되돌릴 때 학습 정보가 있으면 `project:` 안의 `learning_json` 문자열로 보존합니다. JSON 객체를 문자열로 이스케이프한 값입니다. 예를 들어 `learning_json "{\"type\":\"text\"}"`처럼 씁니다. 학습 샘플과 모델 주소가 포함될 수 있으므로 소스를 공유할 때 내용을 확인하세요. 이 필드는 정보만 보존하며 외부 모델 파일의 접근 가능성이나 예측 블록의 동작을 보장하지 않습니다.

텍스트 학습 모델이 있는 작품에서는 `ai_predict("문장")`로 예측하고, `ai_class()`로 가장 높은 분류 이름을 읽습니다. `ai_is_group(0)`은 첫 번째 분류가 결과인지 판정하고 `ai_probability(0)`은 그 분류의 확률을 돌려줍니다. 분류 번호는 학습 정보에 저장된 순서대로 0부터 시작합니다. 모델은 엔트리 서버에서 가져오므로 실행할 때 해당 모델에 접근할 수 있어야 합니다.

숫자 분류 모델은 `ai_number_class(숫자1, 숫자2)`로 예측합니다. 숫자는 모델에 맞춰 1~6개를 전달합니다. `ai_number_group(숫자1, 숫자2, "분류")`는 예측 결과가 해당 분류인지 판정하며, `ai_number_value(숫자1, 숫자2, "분류", "count")`는 해당 분류의 이웃 개수를 돌려줍니다. 값으로 `"probability"`를 지정하면 엔트리의 확률 값을 읽습니다. 이 함수들은 호출할 때마다 예측합니다. 학습 옵션 변경과 재학습 블록은 아직 지원하지 않습니다.

회귀 모델은 `ai_regression(입력1, 입력2)`로 1~6개 숫자 입력의 결과를 예측하고, `ai_regression_accuracy()`로 학습 결과의 결정계수를 읽습니다.

음성 인식은 `voice_record("Kor")`로 시작하고 `voice_text`로 결과를 읽습니다. 녹음 시간을 지정하려면 `voice_record("Kor", 10)`처럼 두 번째 인자에 초를 넣습니다. 언어는 `"Kor"`, `"Eng"`, `"Jpn"`이며, `microphone_available()`과 `microphone_volume()`으로 마이크 상태와 음량을 확인합니다.

이미지 학습 모델은 `ai_image_input()`으로 이미지 입력 창을 엽니다. 영상 예측은 `ai_image_camera("start")`와 `ai_image_camera("stop")`으로 시작하고 멈춥니다. 영상 예측에는 별도로 켠 카메라가 필요합니다.

`camera_screen("on")`과 `camera_screen("off")`으로 카메라를 켜고 끕니다. `camera_flip("hflip")` 또는 `camera_flip("vflip")`으로 영상을 반전하고 `camera_opacity(50)`으로 투명도를 조절합니다.

---

## 1. 시작하기

다음은 Entropy로 작성된 간단한 작품 예제입니다.

```entropy
project:
  title "내 첫 작품"
  fps 60
end

scene "메인화면":
  object "고양이":
    # Initial properties.
    default costume 기본 "cat.png"
    size = 150
    x = 0
    y = -50

    # Global and object-local variables.
    var 체력 = 100

    # Event scripts.
    when start do
      say "안녕!" for 2

      forever:
        if key_down("right"):
          x += 5
        end
        wait 0.02
      end
    end
  end
end
```

블록을 열 때는 `do`, `then`, `:` 중 편한 것을 사용하고, 닫을 때는 `end`를 씁니다.

---

## 2. 변수와 리스트

변수와 리스트는 선언한 위치에 따라 **전역**과 **지역**으로 나뉩니다.

```entropy
# Top-level declarations are global.
var 점수 = 0
list 인벤토리 = ["검", "방패"]

object "플레이어":
  # Object declarations belong to that object.
  var 속도 = 5

  when start do
    점수 += 10
    속도 *= 2

    in 인벤토리 add "포션"
    remove 인벤토리[1]      # 리스트의 첫 번째 항목 삭제
  end
end
```

다른 오브젝트의 이벤트에서 `속도`를 직접 읽거나 바꿀 수 없습니다. 플레이어가 함수를 호출할 때 필요한 값을 인자로 넘기세요. 복제본을 만들면 그 시점의 지역 변수와 리스트가 복사됩니다. 그 뒤 원본이 속도를 바꿔도 이미 만든 복제본의 속도는 그대로입니다. 전역으로 선언한 `점수`와 `인벤토리`는 원본과 모든 복제본이 공유합니다.

문자열 초기값은 숫자처럼 보여도 문자열로 보존합니다. `"0"`과 `0`, `"001"`과 `1`을 디컴파일 과정에서 합치지 않습니다.

삭제된 오브젝트의 지역 변수·리스트는 `var 점수 object "원래_ID" = 0`처럼 저장된 소유자 ID를 남깁니다.

원본의 전역·오브젝트 지역 변수가 섞여 있으면 디컴파일러가 선언 끝에 `order 1` 같은 순번을 붙입니다. 파일을 나눠도 Entry 변수·리스트의 조회 순서를 유지하기 위한 값이며, 제어 흐름은 바꾸지 않습니다. 직접 쓸 때는 1 이상의 정수를 지정하고, 생략한 선언은 순번을 지정한 선언 뒤에 둡니다. 함수 지역 변수에는 쓰지 않습니다.

---

## 3. 조건과 반복

`and`와 `or`는 Entry처럼 양쪽 식을 모두 평가합니다. `i > 0 and 글자[i] == "a"`로 범위 밖 접근을 막을 수는 없습니다. 먼저 범위를 검사한 뒤 안쪽 `if`에서 글자를 읽으세요.

`switch`는 선택할 값을 한 번 계산하고, 리터럴을 적은 첫 `case`만 실행합니다. 여러 값은 쉼표로 묶고, 어떤 값도 맞지 않을 때 실행할 `default`는 마지막에 둡니다. 다음 분기로 이어지지 않으므로 `break`는 필요 없습니다. 분기 안의 `break`·`continue`는 감싸고 있는 반복문에 적용됩니다.

```entropy
switch 점수:
case 0:
  say "아직 시작 전"
case 1, 2:
  say "시작!"
default:
  say "진행 중"
end
```

```entropy
when start do
  # Conditions.
  if 점수 >= 100:
    say "클리어!"
  else:
    say "진행 중"
  end

  # Loops.
  repeat 5:
    forward 10
  end

  # Include both ends; step defaults to 1, and step -1 counts backward.
  for i from 1 to 10 step 2:
    say i
  end

  while 체력 > 0:
    wait 1
  end

  # Wait until a condition becomes true.
  until touching("도착점"):
    move 5 0
  end
end
```

반복은 한 바퀴를 돌 때마다 다음 틱까지 쉽니다. 100번 도는 반복은 60틱 작품에서 약 1.7초가 걸립니다. 계산만 하는 반복은 끝에 `skip`을 넣으면 쉬지 않고 한 틱에 모두 돕니다. 안쪽 반복에도 각각 넣어야 합니다. 끝나지 않는 반복에 넣으면 작품이 멈춥니다.

```entropy
var 합 = 0

when start do
  for i from 1 to 1000:
    합 = 합 + i
    skip
  end
end
```

---

## 4. 움직임과 생김새

```entropy
when start do
  # Movement.
  x = 100               # x 좌표를 100으로 위치하기
  y += 50               # y 좌표를 50만큼 바꾸기
  move 20 -20           # x, y 만큼 이동하기
  go "mouse"            # 마우스 포인터로 이동하기
  forward 10 at 90      # 90도 방향으로 10만큼 움직이기
  bounce                # 화면 끝에 닿으면 튕기기

  # Rotation.
  angle = 90            # 방향을 90도로 정하기
  turn 45               # 방향을 45도만큼 회전하기
  look "적"             # '적' 오브젝트 쪽 바라보기

  # Appearance.
  show                  # 모양 보이기
  hide                  # 모양 숨기기
  costume = "공격"      # '공격' 모양으로 바꾸기
  next costume          # 다음 모양으로 바꾸기

  effect_color = 50     # 색깔 효과 정하기
  clear effects         # 효과 모두 지우기
end
```

---

## 5. 이벤트와 신호

```entropy
when start do              # 시작하기 버튼을 클릭했을 때
when click do              # 오브젝트를 클릭했을 때
when key "space" do        # 스페이스 키를 눌렀을 때
when scene start do        # 장면이 시작되었을 때
when cloned do             # 자신의 복제본이 처음 생성되었을 때

---

when start do
  send "게임시작"          # 신호 보내기 (바로 다음 줄 실행)
  call "보스등장"          # 신호 보내고 기다리기 (끝날 때까지 대기)
end

when signal "게임시작" do  # 신호를 받았을 때
  clone "적"               # '적' 오브젝트 복제하기
end
```

디컴파일 결과의 `@entry.message_cast_wait("게임시작", @null)`처럼 `@entry.`로 시작하는 줄은 원본의 값 칸에 끼워진 신호 블록입니다. 값 칸에서는 받는 코드가 끝날 때까지 기다리지 않습니다. 이런 일반 블록 형태는 [10장](#10-일반-블록-형태-entry)에서 설명합니다.

---

## 6. 객체 정보와 내장 함수

자신이나 다른 오브젝트의 상태를 읽거나 수학 계산을 할 수 있습니다. 대상의 이름을 생략하면 '자기 자신'을 의미합니다.

```entropy
when start do
  # Object state.
  var 내위치 = x
  var 마우스y = y("mouse")
  var 적거리 = distance("적")
  var 지금모양 = costume

  # Conditions and runtime state.
  if mouse_down: ... end           # 마우스를 클릭했는가?
  if touching("벽"): ... end       # 벽에 닿았는가?
  if timer > 10: ... end           # 초시계 값

  # Math and helper functions.
  var 랜덤 = random(1, 10)         # 1부터 10 사이 무작위 수
  var 작은값 = min(7, 3)          # 3 (max는 큰 값)
  var 이름길이 = length("엔트리")    # 문자열 길이
  var 첫글자 = "엔트리"[1]         # "엔". 함수 결과와 괄호식에도 [위치]를 붙일 수 있음
  var 앞두글자 = slice("엔트리", 1, 2)  # "엔트". 1부터 세고 끝 글자도 포함. 범위를 벗어나면 오류
  var 시작확인 = starts_with("엔트리", "엔")  # true
  var 끝확인 = ends_with("엔트리", "리")      # true
  var 정리 = trim("  엔트리  ")          # "엔트리" (trim_start/trim_end는 한쪽만)
  var 반복 = repeat_text("ab", 3)       # "ababab"
  var 채움 = pad_start("7", 4, "0")    # "0007" (pad_end는 뒤에 채움)
end
```

문자열 반복 횟수·padding 목표 길이는 소수점을 버립니다. 0 이하이면 반복은 빈 문자열, padding은 원래 문자열입니다. padding의 채울 글자를 생략하면 공백이며, 빈 문자열을 주면 원래 문자열을 돌려줍니다. 목표 길이를 넘는 마지막 채움은 잘립니다. `trim`은 탭·줄바꿈·유니코드 공백도 지웁니다.

---

## 7. 글상자, 붓, 소리

일반 `object` 대신 `text` 키워드를 사용하면 글상자를 만들 수 있습니다.

```entropy
# Text boxes.
text "점수판":
  font_color = #ff0000
  bg_color = transparent

  when start do
    write "점수: "
    append 점수      # 뒤에 이어 쓰기
  end
end

# Pen and sound.
object "펜":
  draw_width = 5
  draw_color = #0000ff
  sound 팝 "pop.mp3"

  when start do
    start draw                 # 그리기 시작
    play sound "팝" for 1      # 1초간 소리 재생
    stop draw                  # 그리기 멈춤
    clear draw                 # 모든 붓 지우기
  end
end
```

---

## 8. 함수 (Function)

자주 사용하는 로직을 함수로 묶을 수 있습니다. `return 값`은 조건문·반복문 안에서도 함수를 끝내고 값을 돌려줍니다. 값 없는 `return`은 함수만 끝냅니다. 값을 돌려주는 함수에서 값 없이 끝나는 경로의 결과는 0입니다.

함수의 `var`는 호출마다 독립된 지역 변수입니다. 중첩 블록에서 같은 이름으로 선언하면 그 블록에서만 바깥 변수를 가립니다. 같은 범위에서 같은 이름을 다시 선언하면 오류입니다. Entry 지역 변수의 규칙상 빈 문자열과 `false`를 지역 변수로 읽으면 0이 됩니다.

`function calculate(n) as "계산하기":`처럼 코드 이름과 Entry 표시 이름을 구분할 수 있습니다. 파일 분리로 함수 순서가 바뀔 때는 디컴파일러가 `order 1` 같은 순번을 붙여 원래 순서를 보존합니다.

실행 본문 없이 `return`만 있는 함수는 EntryJS에서 반환 식을 반복 평가할 수 있습니다. W0009의 안내에 따라 `return` 앞에 `stop`을 적으면 확인한 네이티브 실행에서는 한 번 평가합니다.

```entropy
object "플레이어":
  # A function called as a statement.
  function 이동하기(속도):
    forward 속도
    bounce
  end

  # A function returning a value.
  function 대미지계산(기본공격력):
    if 기본공격력 <= 0:
      return 0
    end
    var 크리티컬 = random(1, 2)
    return 기본공격력 * 크리티컬
  end

  when start do
    이동하기(10)
    var 최종대미지 = 대미지계산(50)
  end
end
```

---

## 9. 파일 나누기 (모듈화)

`use`는 파일 내용을 그 자리에 붙여 넣습니다. 별도 실행이나 초기화 단계가 생기지 않으며, 함수의 범위도 바꾸지 않습니다. 경로는 `use`를 적은 파일이 있는 폴더를 기준으로 찾습니다.

디컴파일러는 다음처럼 나눕니다. 내용이 없는 `var.etp`, `func.etp`, `table.etp`는 만들지 않습니다.

```text
entry.etp                     작품 정보와 파일 연결
var.etp                       전역 변수·리스트, 원본 선언 순서 유지
func.etp                      전역 함수
table.etp                     테이블
scene/게임화면.etp             장면과 오브젝트 목록
objects/게임화면/플레이어.etp   속성·지역 변수·이벤트·오브젝트 소유 함수
data/채보.etp                  긴 리스트 선언
assets/                       이미지·소리 파일
```

장면이 하나면 `objects/` 아래의 장면 폴더를 생략합니다. 모양·소리 선언이 긴 오브젝트는 같은 폴더의 `<이름>.assets.etp`로 선언을 나눕니다. 이 파일도 편집 가능한 소스이며 이미지·소리 파일과는 구분됩니다. 리소스를 한 오브젝트에 묶어야 하는 함수는 해당 오브젝트에 남깁니다.

**`entry.etp`**

```entropy
project:
  title "내 게임"
end

use "var.etp"
use "scene/게임화면.etp"
use "func.etp"
```

**`scene/게임화면.etp`**

```entropy
scene "게임화면":
  useobject "../objects/플레이어.etp"
  usetext "../objects/점수판.etp"
end
```

**`objects/플레이어.etp`**

```entropy
x = -100

when start do
  say "준비 완료!"
end
```

`useobject`·`usetext`는 파일 이름을 오브젝트 이름으로 쓰고 `object`·`text` 블록을 감싸 줍니다. 파일에 직접 블록을 적고 일반 `use`로 불러와도 됩니다. 모양·소리 경로는 시작 파일의 폴더 또는 `--assets`로 지정한 폴더를 기준으로 찾습니다.

`size 가로 세로`는 오브젝트에 저장된 크기를 보존합니다. 모양 파일의 크기는 `costume` 선언의 `size`로, 배율은 `size = 값`으로 지정합니다.

```bash
bun entropy decompile work.ent -o work
bun entropy check work/entry.etp
bun entropy build work/entry.etp -o edited.ent

# 이미지·소리를 쓰지 않고 모든 소스와 리소스 선언을 읽고 싶을 때
bun entropy decompile work.ent -o source --no-assets
```

`--no-assets`도 모양의 크기와 소리 길이, 코드 조각을 보존합니다. 이미지·소리 파일은 저장하지 않으므로 실제 재생에 쓰려면 에셋도 준비해야 합니다. 라이브러리의 `decompileProject`·`decompileEnt`는 시작 소스를 `source`, 추가 `.etp` 파일을 `files`, 미디어를 `assets`로 돌려줍니다. `{ inline: true }`이면 모든 소스를 `source`에 넣고 `files`는 비웁니다.

신호는 `signal.etp`에 `signal "게임시작"`처럼 선언합니다. 선언 순서와 쓰이지 않는 신호도 보존합니다. 같은 표시 이름의 다른 신호는 `signal "첫번째" as "게임시작"`처럼 구분하며, 이벤트와 `send`에는 코드 이름을 씁니다. 새 소스에서는 선언 없이 이벤트·전송에 쓴 신호도 자동으로 만들어집니다.

옮겨 놓은 변수·리스트 모니터 위치는 기본으로 보존합니다. API의 `{ positions: false }`로 생략할 수 있습니다. `diagnostics`에는 변환 문제의 원본 JSON 경로와 블록 ID, 도움말이 있습니다. `compareEntryProjects(original, rebuilt)`는 첫 왕복에서 사라진 정보도 대조하며, CLI에서는 `check work.ent --report roundtrip.json`으로 결과를 저장합니다.

`fraction(x)`는 Entry 소수 부분 연산입니다. `x`와 문자 읽기 `식[위치]`의 위치는 한 번 평가합니다. 거듭제곱의 변하는 밑과 리스트 복합 대입의 위치도 한 번 고정합니다. `리스트[위치] += 값`의 위치는 숫자로 지정하세요.

Entry의 숫자·영문·한글 내용 판정은 `is_number(x)`, `is_english(x)`, `is_korean(x)`입니다. `type(x) == "number"`도 계속 지원하지만, `"string"`·`"boolean"`·`"list"` 비교는 자료형 검사로 오해될 수 있어 거절합니다. 사용자 함수 `type`과 변수 `device`를 선언했다면 그 선언이 우선합니다.

---

## 10. 일반 블록 형태 (`@entry`)

`.ent`를 되돌릴 때 `forward 10` 같은 보통 문법으로 쓰면 원래 블록과 달라지는 경우가 있습니다. 명령 블록이 값 칸에 들어가 있거나, 빈 칸에 기본값이 채워지거나, 이 문법이 모르는 블록 종류인 경우입니다. 이때 Entropy는 어느 자리에든 쓸 수 있는 **일반 블록 형태**를 씁니다. 보통 문법으로 다시 컴파일해도 같은 JSON이 나오는 블록은 그대로 보통 문법으로 적습니다.

```entropy
when start do
  forward 10                                  # 보통 문법
  say @entry.move_direction(10, @null)        # 값 칸에 들어간 명령 블록
  @entry.calc_basic(1, 'PLUS', 2)             # 문장 자리에 놓인 값 블록
  @entry.repeat_basic(3) {                    # 값 칸에 들어간, 안에 코드가 있는 블록
    forward 1
  }
end
```

### 문법

```
@entry.블록종류(매개변수, ...) @backup(이전 매개변수, ...) @meta '{"추가":"필드"}' { 첫째 목록 } { 둘째 목록 }
@entry."공백이 있는 종류"(...)
```

- `@entry.종류`는 블록의 `type`을 그대로 씁니다. 종류가 식별자로 쓸 수 없는 글자를 가지면 따옴표로 감쌉니다. 모르는 종류도 그대로 컴파일합니다.
- 매개변수는 저장된 `params` 순서와 개수 그대로입니다. 고치거나 기본값을 채우지 않습니다.
  - 값 식이나 다른 `@entry` 블록: 블록 매개변수
  - `'글자'`: 문자열 (드롭다운 값 포함). 변수·리스트·신호·장면·오브젝트·모양·소리·표를 고르는 칸에서는 이름을 쓰며 컴파일러가 ID로 바꿉니다
  - `@null`: 빈 칸
  - `@field(3)`, `@field(true)`: 블록이 아닌 숫자·참거짓 값
  - `@json('{"k":1}')`: 그 밖의 JSON 값
- `{ ... }`는 `statements`의 목록 하나입니다. 여러 개를 이어 쓰고, 빈 목록은 `{ }`, 목록 자리의 `null`은 `{ @null }`입니다.
- `@backup(...)`은 엔트리가 함수 호출 블록에 남기는 `_backupParams`(함수의 매개변수를 바꾸기 전의 인수)입니다. 매개변수와 같은 방식으로 적습니다.
- `@meta`는 블록의 나머지 필드(`movable`, `emphasized`, 블록 메모 `comment` 등)입니다. 없으면 기본 필드를 씁니다.
- 어느 자리에든 놓을 수 있습니다. 문장 자리, 값 칸, 조건 칸, 산술식 안, 조건 안의 산술식 안에서도 마찬가지입니다. `@entry.stop_repeat()`를 값으로 쓰는 것도 됩니다.

### 이름 대신 ID로 적는 법

- `'=글자'`는 저장된 글자 그대로입니다. 작품에 없는 변수 ID처럼 가리키는 대상이 없는 값을 보존할 때 씁니다.
- `'~오브젝트:이름'`은 다른 오브젝트의 지역 변수·리스트·모양·소리, `'~함수:번호'`는 다른 함수의 지역 변수(0부터)입니다.
- 블록 종류도 `func:함수이름`, `param:매개변수이름`, `=종류`로 쓸 수 있습니다.

### 떠 있는 스크립트와 위치

```entropy
@at 120 -40                 # 다음 스크립트의 작업 영역 위치
@thread {                   # 이벤트 블록으로 시작하지 않는 스크립트
  forward 5
}
```

`@thread`는 첫 블록이 이벤트가 아닌 스크립트, 메모만 있는 스크립트, 빈 스크립트를 담습니다. `@at x y`는 자동 배치와 다른 위치일 때만 붙습니다.

### 함수 정의

머리가 보통 문법으로 표현되지 않는 함수는 선언 뒤에 덧붙입니다.

```entropy
function 이름(a) @header @entry.function_field_label(...) @create '{...}' @entity '{...}':
  ...
end
```

`@header`는 정의 머리 블록, `@create`는 정의 블록의 나머지 필드, `@entity`는 함수 항목의 나머지 필드(지역 변수 이름과 시작 값 등)입니다. 정의 스택이 함수의 첫 스택이 아니었다면 `@create`에 `"threadIndex"`(그 스택의 순서, 0부터)가 들어갑니다. 함수 정의 앞뒤에 따로 놓인 스크립트는 함수 몸통 끝에 `@thread { ... }`로 붙습니다.

### 코드 밖의 상태

`.ent`에는 코드 말고도 편집기 상태가 들어 있습니다. 보통은 기본값이라 `.etp`에 나오지 않고, 기본값과 다를 때만 `project:` 안에 한 줄씩 적힙니다.

```entropy
project:
  title "작품"
  fps 60
  menu_width 320          # 편집기 왼쪽 메뉴 너비 (기본 280)
  canvas_width 640        # 실행 화면 너비 (기본 480)
  selected "고양이"        # 열어 둔 오브젝트 (기본은 첫 오브젝트). 지워진 오브젝트의 id는 "=id" 로 적습니다.
  timer_name "초시계"      # 초시계 모니터의 이름, 값, 보임, 위치
  timer_value 12
  timer_visible true
  timer_x 100
  timer_y -40
  answer_value "안녕"      # 대답 모니터 (answer_visible, answer_x, answer_y)
  expansion_blocks "weather,gps"   # 켜 둔 확장 블록 모듈 (비어 있어도 적으면 그대로 비어 있습니다)
  ai_blocks "vision"               # 켜 둔 인공지능 블록 모듈
end
```

- 코드가 확장·인공지능 블록을 쓰는데 두 줄이 없으면 컴파일러가 필요한 모듈을 켭니다. 두 줄이 있으면 적힌 그대로 둡니다. 되돌릴 때는 코드가 모듈 블록을 쓰거나 목록이 비어 있지 않을 때만 두 줄을 적습니다.
- 모양 줄 끝의 `type "svg"` 는 엔트리가 저장한 그림 종류가 파일 확장자와 다를 때, `@meta '{...}'` 는 그 밖의 저장 필드(`dimension`)를 담습니다.
- 표 차트 줄 끝의 `@meta '{...}'` 는 이름 붙은 옵션이 모르는 차트 설정(bin, order, id)을 담습니다.
- 슬라이드 변수의 `from "0" to "10"` 처럼 문자열로 적으면 저장된 문자열 범위를 그대로 지킵니다.
- 오브젝트의 `scale_ratio_x = 0.8` / `scale_ratio_y` 는 `scale_x = 80` 으로 정확히 만들 수 없는 저장 배율(부동소수 오차)을 그대로 적을 때 씁니다. 글상자의 `text_label = "..."` 은 화면에 쓰는 글과 따로 저장된 글상자 이름입니다.

### 무엇이 그대로 돌아오나

`.ent → .etp → .ent`와 `.etp → .ent → .etp`에서 다음을 보존합니다.

- 스크립트 구조: 모든 블록 종류, 매개변수 위치·개수, 빈 칸, 문장 목록, 스크립트 순서
- 변수·리스트·신호·장면·오브젝트·모양·소리·표를 가리키는 값과, 가리키는 대상이 없는 값
- 블록 메모(글, 크기, 펼침 상태), 함수 정의(머리 블록의 편집기 플래그·지역 변수·표시 이름·스택 순서), 스크립트 위치(자동 배치와 다를 때)
- `_backupParams`, `deletable` 같은 블록 플래그, 다른 오브젝트의 모양·소리를 가리키는 값, 오브젝트 안의 실시간 변수

- 편집기 상태: 변수·리스트의 값·항목·모니터 위치와 크기, 슬라이드 범위, 초시계와 대답 모니터, 선택한 오브젝트, 편집기 너비, 켜 둔 모듈 목록

다시 만들어지는 것은 보존 대상이 아닙니다.

- 블록 ID와 중첩 블록의 x, y 좌표, 블록 메모의 x, y (엔트리가 불러올 때 배치를 새로 계산합니다)
- 함수 정의 블록 뒤에 몸통이 따로 이어 붙은 옛 저장 형태 (엔트리가 불러올 때 몸통을 정의 블록 안으로 옮기므로 `EntryJS code.js`의 `Code.load`와 같게 취급합니다)
- 서버나 엔트리가 정하는 값: 좋아요·조회수·공개 여부·원본 작품·상위 작품 같은 작품 정보, 장면·함수·모양·소리의 `id`, 엔트리가 불러올 때 고치는 값(대답 변수 이름, 모니터 x·y의 0, 표 칸의 숫자 변환, 글상자 `font`)
- 5000개를 넘는 리스트 (엔트리가 불러올 때 뒤쪽 5000개만 남기고 잘라 내므로 컴파일러가 거절합니다)

`bun entropy check work.ent`와 `compareEntryProjects`는 같은 정의(`packages/decompiler/src/exact.ts`)로 이 범위를 블록 단위로 정확히 대조합니다. 블록 ID가 문자열 값으로 박혀 있던 경우(예: 소리 ID와 같은 글자의 문자열)는 ID가 새로 만들어지므로 첫 왕복에서는 일반 형태였다가 두 번째 왕복에서 보통 문법으로 바뀔 수 있습니다. 두 번째 왕복부터 글자가 바뀌지 않습니다.


### 되돌리기 방식 (규칙과 검증)

`.ent`를 `.etp`로 되돌릴 때 어떤 블록을 보통 문법으로 쓰고 어떤 블록을 일반 형태로 쓸지 정하는 방식이 둘 있습니다.

- 기본(규칙): 블록만 보고 정합니다. 컴파일러가 블록을 만드는 모양(매개변수 개수, 값의 종류, 이름을 되찾을 수 있는지 등)과 다르면 그 블록을 일반 형태로 씁니다. 컴파일을 하지 않으므로 빠릅니다.
- 검증: 되돌린 결과를 다시 컴파일해 원본과 어긋난 블록을 일반 형태로 바꿉니다. 어긋남이 없을 때까지 반복해서 느립니다. `bun entropy check work.ent` 는 항상 이 방식이고, `bun entropy decompile work.ent --verify` 로 같은 결과를 얻습니다. 코드에서는 `decompileProject(project, entries, { exact: 'verify' })` 입니다.

규칙은 컴파일러가 모르는 블록 모양을 만나면 일반 형태로 두는 쪽으로 기웁니다. 규칙이 보통 문법으로 쓴 블록이 다시 컴파일했을 때 달라지면 `check` 가 알려 줍니다.
