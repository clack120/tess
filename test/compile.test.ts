import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProject } from '@entropy/compiler';
import { verifyEntryProject } from '@entropy/compiler';
import { makeEntryBundle } from '@entropy/compiler';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function compileScript(body: any, { before = '', kind = 'object', costumes = '' } = {}) {
  const source = `${before}
scene "s":
  ${kind} "o":
    ${costumes}
    when start do
${body.split('\n').map((line: any) => `      ${line}`).join('\n')}
    end
  end
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, [], result.errors.map((e) => `${e.line}: ${e.message}`).join('\n'));
  const object = result.project!.objects.find((o) => o.name === 'o');
  return { project: result.project, thread: JSON.parse(object!.script)[0], result };
}

function sketch(block: any) {
  if (block === null || block === undefined) return '_';
  if (typeof block !== 'object') return String(block);
  const params = (block.params ?? []).map(sketch).filter((p: any) => p !== '_');
  const statements = (block.statements ?? []).map((s: any) => `{${s.map(sketch).join(' ')}}`);
  return `${block.type}(${[...params, ...statements].join(' ')})`;
}

test('이벤트 블록으로 시작하는 스크립트를 만든다', () => {
  const { thread } = compileScript('forward 10');
  assert.equal(thread[0].type, 'when_run_button_click');
  assert.equal(thread[0].x, 50);
  assert.equal(sketch(thread[1]), 'move_direction(number(10))');
});

test('구형 비교 블록은 불리언 조건으로 원본 형태를 유지한다', () => {
  for (const type of ['boolean_equal', 'boolean_bigger', 'boolean_smaller', 'boolean_and', 'boolean_or']) {
    const { thread } = compileScript(`wait entry_value("${type}", "03", "3")`);
    assert.equal(thread[1].type, 'wait_until_true');
    assert.equal(thread[1].params[0].type, type);
    assert.equal(sketch(thread[1].params[0]), `${type}(text(03) text(3))`);
  }
});

test('say / think 를 dialog 계열로 바꾼다', () => {
  const { thread } = compileScript('say "안녕"\nsay "안녕" for 2\nthink "음"');
  assert.equal(sketch(thread[1]), 'dialog(text(안녕) speak)');
  assert.equal(sketch(thread[2]), 'dialog_time(text(안녕) number(2) speak)');
  assert.equal(sketch(thread[3]), 'dialog(text(음) think)');
});

test('x = / x += 를 서로 다른 블록으로 바꾼다', () => {
  const { thread } = compileScript('x = 100\nx += 10\nx -= 5');
  assert.equal(sketch(thread[1]), 'locate_x(number(100))');
  assert.equal(sketch(thread[2]), 'move_x(number(10))');
  assert.equal(sketch(thread[3]), 'move_x(number(-5))');
});

test('costume / costume_number 로 자기·다른 오브젝트의 모양 이름·번호를 읽는다', () => {
  const source = `
scene "s":
  object "다른":
    default costume 기본 "a.png" size 1 1
    costume 점프 "b.png" size 1 1
  end
  object "o":
    default costume 기본 "a.png" size 1 1
    when start do
      var 이름 = costume("다른")
      var 번호 = costume_number("다른")
      var 내이름 = costume
      var 내번호 = costume_number
    end
  end
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));

  const object = result.project!.objects.find((o) => o.name === 'o');
  const otherId = result.project!.objects.find((o) => o.name === '다른')!.id;
  const thread = JSON.parse(object!.script)[0];
  assert.match(sketch(thread[1]), new RegExp(`^set_variable\\(\\w+ coordinate_object\\(${otherId} picture_name\\)\\)$`));
  assert.match(sketch(thread[2]), new RegExp(`^set_variable\\(\\w+ coordinate_object\\(${otherId} picture_index\\)\\)$`));
  assert.match(sketch(thread[3]), /^set_variable\(\w+ coordinate_object\(self picture_name\)\)$/);
  assert.match(sketch(thread[4]), /^set_variable\(\w+ coordinate_object\(self picture_index\)\)$/);
});

test('move x y 는 엔트리 블록 두 개로 펼친다', () => {
  const { thread } = compileScript('move 20 -30');
  assert.equal(sketch(thread[1]), 'move_x(number(20))');
  assert.equal(sketch(thread[2]), 'move_y(number(-30))');
});

test('시간이 붙은 이동은 시간이 첫 번째 파라미터다', () => {
  const { thread } = compileScript('move 50 0 in 1\ngo 10 20 in 2\nturn 90 in 0.5');
  assert.equal(sketch(thread[1]), 'move_xy_time(number(1) number(50) number(0))');
  assert.equal(sketch(thread[2]), 'locate_xy_time(number(2) number(10) number(20))');
  assert.equal(sketch(thread[3]), 'rotate_by_time(number(0.5) angle(90))');
});

test('flip x 는 엔트리의 flip_y (좌우 뒤집기) 다', () => {
  const { thread } = compileScript('flip x\nflip y');
  assert.equal(thread[1].type, 'flip_y');
  assert.equal(thread[2].type, 'flip_x');
});

test('while true 는 계속 반복하기가 된다', () => {
  const { thread } = compileScript('while true:\n  wait 1\nend');
  assert.equal(thread[1].type, 'repeat_inf');
});

test('until 은 repeat_while_true 의 until 모드다', () => {
  const { thread } = compileScript('until 점수 > 3:\n  wait 1\nend', { before: 'var 점수 = 0' });
  assert.equal(thread[1].type, 'repeat_while_true');
  assert.equal(thread[1].params[1], 'until');
});

test('wait 은 숫자면 초, 판단이면 기다리기 블록이다', () => {
  const { thread } = compileScript('wait 1.5\nwait mouse_down');
  assert.equal(thread[1].type, 'wait_second');
  assert.equal(thread[2].type, 'wait_until_true');
});

test('stop 계열을 stop_object 의 대상으로 구분한다', () => {
  const { thread } = compileScript('stop\nstop other\nstop me\nstop them\nstop all');
  assert.deepEqual(thread.slice(1).map((b: any) => b.params[0]),
    ['thisThread', 'otherThread', 'thisOnly', 'other_objects', 'all']);
});

test('리스트 인덱스를 엔트리와 같은 1부터로 그대로 옮긴다', () => {
  const { thread } = compileScript(
    '기록[1] = 9\nin 기록 insert 5 at 2\nremove 기록[1]\nvar a = 기록[1]',
    { before: 'list 기록 = [1, 2, 3]' },
  );
  assert.equal(sketch(thread[1].params[1]), 'number(1)');
  assert.equal(sketch(thread[2].params[2]), 'number(2)');
  assert.equal(sketch(thread[3].params[0]), 'number(1)');
  assert.equal(sketch(thread[4].params[1].params[3]), 'number(1)');
});

test('slice/index_of 의 인덱스도 그대로 옮긴다 (양끝 포함, 1부터)', () => {
  const { thread } = compileScript('var a = slice("abcdef", 1, 3)\nvar b = index_of("abc", "b")');
  assert.equal(sketch(thread[1].params[1]), 'substring(text(abcdef) number(1) number(3))');
  assert.equal(sketch(thread[2].params[1]), 'index_of_string(text(abc) text(b))');
});

test('전역 변수와 오브젝트 변수를 구분해서 등록한다', () => {
  const source = `var 전역 = 1
scene "s":
  object "o":
    var 로컬 = 2
    when start do
      전역 += 로컬
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const global = project!.variables.find((v) => v.name === '전역');
  const local = project!.variables.find((v) => v.name === '로컬');
  assert.equal(global!.object, null);
  assert.equal(local!.object, project!.objects[0].id);
});

test('리스트 초기값이 array 로 들어간다', () => {
  const { project } = compileProject('list 기록 = [1, "둘", 3]', { path: 'x.etp' });
  const list = project!.variables.find((v) => v.name === '기록');
  assert.equal(list!.variableType, 'list');
  assert.deepEqual(list!.array, [{ data: 1 }, { data: '둘' }, { data: 3 }]);
});

test('범위를 준 변수는 슬라이드 변수로 나간다', () => {
  const result = compileProject(`
var depth = 2 from 0 to 4
var plain = 2
scene "s":
  object "o":
    when start do
      x = depth
    end
  end
end`, { path: 'main.etp' });
  assert.equal(result.errors.length, 0, result.errors[0]?.message);
  const depth = result.project!.variables.find((item) => item.name === 'depth')!;
  assert.equal(depth.variableType, 'slide');
  assert.equal(depth.minValue, 0);
  assert.equal(depth.maxValue, 4);
  const plain = result.project!.variables.find((item) => item.name === 'plain')!;
  assert.equal(plain.variableType, 'variable');
  assert.equal(plain.minValue, undefined);
});

test('슬라이드 변수의 두 끝은 숫자여야 한다', () => {
  const result = compileProject(`
var depth = 2 from "가" to 4
scene "s":
  object "o":
    when start do
      x = depth
    end
  end
end`, { path: 'main.etp' });
  assert.ok(result.errors.some((error) => /슬라이더/.test(error.message)), '숫자가 아니면 알린다');
});

test('신호를 messages 로 모으고 같은 id 를 쓴다', () => {
  const source = `scene "s":
  object "a":
    when start do
      send "출발"
    end
  end
  object "b":
    when signal "출발" do
      say "받았다"
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  assert.equal(project!.messages.length, 1);
  const id = project!.messages[0].id;
  const [a, b] = project!.objects.map((o) => JSON.parse(o.script)[0]);
  assert.equal(a[1].params[0], id);
  assert.equal(b[0].params[1], id);
});

test('jump 가 장면 id 를 가리킨다', () => {
  const source = `scene "하나":
  object "o":
    when start do
      jump "둘"
    end
  end
end
scene "둘":
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const thread = JSON.parse(project!.objects[0].script)[0];
  assert.equal(thread[1].type, 'start_scene');
  assert.equal(thread[1].params[0], project!.scenes[1].id);
});

test('return 이 없는 함수는 일반 함수, 있으면 값 함수가 된다', () => {
  const source = `function 알림(내용):
  say 내용
end

function 두배(값):
  return 값 * 2
end

scene "s":
  object "o":
    when start do
      알림("안녕")
      var a = 두배(21)
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const [normal, value] = project!.functions;
  assert.equal(normal.type, 'normal');
  assert.equal(value.type, 'value');
  assert.equal(JSON.parse(normal.content)[0][0].type, 'function_create');
  assert.equal(JSON.parse(value.content)[0][0].type, 'function_create_value');

  // Void calls include an extra icon slot.
  const thread = JSON.parse(project!.objects[0].script)[0];
  assert.equal(thread[1].type, `func_${normal.id}`);
  assert.equal(thread[1].params.length, 2);
  assert.equal(thread[2].params[1].type, `func_${value.id}`);
  assert.equal(thread[2].params[1].params.length, 1);
});

test('함수 매개변수는 stringParam 블록으로 이어진다', () => {
  const source = `function 더하기(a, b):
  return a + b
end
scene "s":
  object "o":
    when start do
      var c = 더하기(1, 2)
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const create = JSON.parse(project!.functions[0].content)[0][0];
  const first = create.params[0].params[1];
  const second = first.params[1];
  assert.equal(create.params[0].type, 'function_field_label');
  assert.equal(create.params[0].params[0], '더하기');
  assert.match(first.params[0].type, /^stringParam_/);
  assert.match(second.params[0].type, /^stringParam_/);
  const body = JSON.stringify(create.params[3]);
  assert.ok(body.includes(first.params[0].type));
  assert.ok(body.includes(second.params[0].type));
});

test('함수 안의 var 는 엔트리 함수 지역 변수가 된다', () => {
  const source = `function 합(n):
  var 총합 = 0
  총합 += n
  return 총합
end
scene "s":
  object "o":
    when start do
      var a = 합(3)
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const fn = project!.functions[0];
  assert.equal(fn.localVariables.length, 1);
  assert.equal(fn.localVariables[0].name, '총합');
  assert.equal(fn.localVariables[0].value, 0);
  // Entry identifies function locals by generated IDs rather than their names.
  assert.match(fn.localVariables[0].id, new RegExp(`^${fn.id}_[a-z0-9]{4}$`));
  assert.equal(fn.useLocalVariables, true);
  assert.ok(fn.content.includes(`["${fn.localVariables[0].id}"`));
  assert.ok(fn.content.includes('set_func_variable'));
  assert.ok(fn.content.includes('get_func_variable'));
});

test('오브젝트 속성이 entity 로 들어간다', () => {
  const source = `scene "s":
  object "o":
    name "주인공"
    costume 기본 "a.png" size 200 100
    x = -50
    y = 20
    scale_x = 150
    angle = 30
    way = 180
    visible false
    lock true
    rotation vertical
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const object = project!.objects[0];
  assert.equal(object.name, '주인공');
  assert.equal(object.objectType, 'sprite');
  assert.equal(object.rotateMethod, 'vertical');
  assert.equal(object.lock, true);
  assert.deepEqual(object.entity, {
    x: -50, y: 20, regX: 100, regY: 50, scaleX: 1.5, scaleY: 1,
    rotation: 30, direction: 180, width: 200, height: 100,
    font: 'undefinedpx ', visible: false,
  });
  assert.equal(object.selectedPictureId, object.sprite.pictures[0].id);
  assert.equal(object.sprite.pictures[0].dimension!.width, 200);
});

test('글상자는 textBox 로, 글꼴 정보가 entity 에 들어간다', () => {
  const source = `scene "s":
  text "t":
    text_content = "점수"
    font = "DungGeunMo"
    font_size = 24
    font_color = #ff0000
    bg_color = transparent
    text_bold = true
    text_align = left
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const object = project!.objects[0];
  assert.equal(object.objectType, 'textBox');
  assert.equal(object.text, '점수');
  assert.equal(object.entity.font, 'bold 24px DungGeunMo');
  assert.equal(object.entity.colour, '#ff0000');
  assert.equal(object.entity.bgColor, 'transparent');
  assert.equal(object.entity.textAlign, 1);
  assert.equal(object.entity.fontSize, 24);
});

test('글상자의 size 가로 세로 가 entity 크기가 된다', () => {
  const source = `scene "s":
  text "t":
    text_content = "이름:\\n\\n죄목:"
    font_size = 14
    line_break = true
    size 65.49 104.65
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const { entity } = project!.objects[0];
  assert.equal(entity.width, 65.49);
  assert.equal(entity.height, 104.65);
});

test('size 가로 세로 가 없으면 글자 수로 어림잡은 크기를 쓴다', () => {
  const source = `scene "s":
  text "t":
    text_content = "가나다"
    font_size = 20
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const { entity } = project!.objects[0];
  assert.equal(entity.width, 3 * 20 * 0.85);
  assert.equal(entity.height, 22);
});

test('size = 배율과 size 가로 세로 는 서로 다른 것을 정한다', () => {
  const source = `scene "s":
  text "t":
    text_content = "가"
    size 80 30
    size = 150
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const { entity } = project!.objects[0];
  assert.equal(entity.width, 80);
  assert.equal(entity.height, 30);
  assert.equal(entity.scaleX, 1.5);
  assert.equal(entity.scaleY, 1.5);
});

function runCalc(block: any): number {
  if (block === null || typeof block !== 'object') return Number(block);
  const p = block.params ?? [];
  switch (block.type) {
    case 'number': case 'text': return Number(p[0]);
    case 'calc_basic': {
      const left = runCalc(p[0]);
      const right = runCalc(p[2]);
      const ops: Record<string, number> = {
        PLUS: left + right, MINUS: left - right, MULTI: left * right, DIVIDE: left / right,
      };
      return ops[p[1]]!;
    }
    case 'quotient_and_mod': {
      const left = runCalc(p[1]);
      const right = runCalc(p[3]);
      return p[5] === 'MOD' ? left % right : Math.floor(left / right);
    }
    default: throw new Error(`계산할 수 없는 블록: ${block.type}`);
  }
}

const MATH_CASES = [
  ['3 - 2 * (3 + 7 - 2 * 5)', 3],
  ['(2 + 3) * 4', 20],
  ['10 - 2 - 3', 5],
  ['2 * 3 + 4 * 5', 26],
  ['100 / 5 / 2', 10],
  ['1 + 2 * 3 - 4 / 2', 5],
  ['((1 + 2) * (3 + 4)) - 5', 16],
  ['7 % 3 + 8 // 3', 3],
  ['-3 + 5', 2],
  ['2 - -3', 5],
  ['(3 - 2) * (3 + 7 - 2 * 5)', 0],
];

for (const [expr, expected] of MATH_CASES) {
  test(`수식 ${expr} 를 엔트리 블록으로 옮겨도 값이 같다`, () => {
    const { thread, result } = compileScript(`var r = ${expr}`);
    assert.deepEqual(result.errors, []);
    const set = thread.find((block: any) => block.type === 'set_variable');
    assert.equal(runCalc(set.params[1]), expected);
  });
}

test('괄호가 블록 중첩으로 그대로 남는다', () => {
  const { thread } = compileScript('var r = 3 - 2 * (3 + 7 - 2 * 5)');
  const value = thread.find((block: any) => block.type === 'set_variable').params[1];
  assert.equal(value.type, 'calc_basic');
  assert.equal(value.params[1], 'MINUS');
  assert.equal(value.params[0].params[0], '3');
  const rhs = value.params[2];
  assert.equal(rhs.params[1], 'MULTI');
  assert.equal(rhs.params[2].params[1], 'MINUS');
});

test('모양·소리를 엔트리 리소스 경로로 만든다', () => {
  const { project } = compileScript('', {
    costumes: 'costume 기본 "hero.png" size 10 20\n    sound 점프 "jump.mp3"',
  });
  const object = project!.objects.find((o) => o.name === 'o');
  const picture = object!.sprite.pictures[0];
  const sound = object!.sprite.sounds[0];
  assert.match(picture.fileurl, /^temp\/[a-z0-9]{2}\/[a-z0-9]{2}\/image\/[a-z0-9]{32}\.png$/);
  assert.equal(picture.imageType, 'png');
  assert.match(sound.fileurl, /^temp\/[a-z0-9]{2}\/[a-z0-9]{2}\/sound\/[a-z0-9]{32}\.mp3$/);
  assert.equal(sound.ext, '.mp3');
});

test('force id 는 모양·소리의 엔트리 id 를 그 문자열로 고정한다', () => {
  const { project } = compileScript('', {
    costumes: 'costume 기본 "hero.png" size 10 20 force id "qio1"\n    sound 점프 "jump.mp3" force id "aabb"',
  });
  const object = project!.objects.find((o) => o.name === 'o');
  assert.equal(object!.sprite.pictures[0].id, 'qio1');
  assert.equal(object!.sprite.sounds[0].id, 'aabb');
});

test('force id 가 이미 다른 곳에서 쓰이고 있으면 에러다', () => {
  const source = `
scene "s":
  object "o":
    costume 하나 "a.png" size 1 1 force id "qio1"
    costume 둘 "b.png" size 1 1 force id "qio1"
  end
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /이미 다른/);
});

test('force id 로 고정된 id 는 이 오브젝트 소유가 아니어도 costume = 로 그대로 흘려보낸다', () => {
  const source = `
scene "s":
  object "다른":
    default costume 점프 "jump.png" size 1 1 force id "qio1"
  end
  object "o":
    default costume 기본 "a.png" size 1 1
    when start do
      costume = "qio1"
    end
  end
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));
  const object = result.project!.objects.find((o) => o.name === 'o');
  const thread = JSON.parse(object!.script)[0];
  assert.equal(sketch(thread[1]), 'change_to_some_shape(qio1)');
});

test('use 가 파일을 그 자리에 펼친다', () => {
  const files = {
    '/p/main.etp': `var 점수 = 0
scene "s":
  use "hero.etp"
end`,
    '/p/hero.etp': `object "주인공":
  name "주인공"
  use "hero_script.etp"
end`,
    '/p/hero_script.etp': `when start do
  점수 += 1
end`,
  };
  const result = compileProject(files['/p/main.etp'], {
    path: '/p/main.etp',
    readFile: (target: string) => {
      const text = (files as Record<string, string>)[target];
      if (!text) throw new Error('없음');
      return text;
    },
  });
  assert.deepEqual(result.errors, []);
  assert.equal(result.project!.objects.length, 1);
  const thread = JSON.parse(result.project!.objects[0].script)[0];
  assert.equal(thread[0].type, 'when_run_button_click');
  assert.equal(thread[1].type, 'change_variable');
});

test('키를 뗐을 때 이벤트는 감시 스크립트로 바뀐다', () => {
  const source = `scene "s":
  object "o":
    costume 기본 "a.png" size 10 10
    when key "a" up do
      say "뗐다"
    end
  end
end`;
  const result = compileProject(source, { path: 'x.etp' });
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.every(w => w.code === 'missing-asset'));
  const thread = JSON.parse(result.project!.objects[0].script)[0];
  assert.equal(thread[0].type, 'when_run_button_click');
  assert.equal(thread[1].type, 'repeat_inf');
  assert.equal(thread[1].statements[0][0].type, 'wait_until_true');
});

test('거듭제곱은 제곱·제곱근으로 펼쳐진다', () => {
  const { thread } = compileScript('var a = 3 ** 2\nvar b = 16 ** 0.5\nvar c = 2 ** 3\nvar d = 5 ** 0');
  assert.equal(thread[1].params[1].params[3], 'square');
  assert.equal(thread[2].params[1].params[3], 'root');
  // Expand 2^3 as (2^1)^2 * 2 so growth follows the exponent's bit count.
  assert.equal(sketch(thread[3].params[1]), 'calc_basic(calc_operation(number(2) square) MULTI number(2))');
  assert.equal(sketch(thread[4].params[1]), 'number(1)');
});

test('지수를 계산해서 적을 수 있다', () => {
  const { thread } = compileScript('var a = 8 ** (6 / 3)');
  assert.equal(thread[1].params[1].params[3], 'square');
});

test('지수가 숫자로 정해지지 않으면 알려 준다', () => {
  const bad = compileProject(`var n = 3
scene "s":
  object "o":
    when start do
      var a = 2 ** n
    end
  end
end`, { path: 'x.etp' });
  assert.equal(bad.ok, false);
  assert.match(bad.errors[0].message, /지수는 숫자로 정해져 있어야/);
});

test('random 이 든 밑은 반복 전개 전에 한 번 평가한다', () => {
  const captured = compileProject(`scene "s":
  object "o":
    when start do
      var a = random(1, 10) ** 3
    end
  end
end`, { path: 'x.etp' });
  assert.deepEqual(captured.errors, []);
  assert.equal(captured.project!.functions.length, 1);

  const fine = compileProject(`scene "s":
  object "o":
    when start do
      var a = random(1, 10) ** 0.5
    end
  end
end`, { path: 'x.etp' });
  assert.deepEqual(fine.errors, []);
});

test('딱 떨어지지 않는 지수만 다듬기 함수를 부른다', () => {
  const exact = compileProject(`scene "s":
  object "o":
    when start do
      var a = 4 ** 0.75
    end
  end
end`, { path: 'x.etp' });
  assert.equal(exact.project!.functions.length, 0);

  const inexact = compileProject(`scene "s":
  object "o":
    when start do
      var a = 27 ** (1/3)
    end
  end
end`, { path: 'x.etp' });
  const refiner = inexact.project!.functions[0];
  assert.ok(refiner.content.includes('거듭제곱 다듬기'));
  assert.ok(!refiner.content.includes('[Entropy]'));
  assert.equal(refiner.type, 'value');
  assert.deepEqual(verifyEntryProject(inexact.project!), []);
});

const inObject = (code: string) => `scene "s":
  object "o":
    when start do
      ${code}
    end
  end
end`;

test('엔트리에 없는 오브젝트 · 장면은 에러로 알려 준다', () => {
  const cases: Array<[string, RegExp]> = [
    ['go "없는오브젝트"', /오브젝트가 없습니다/],
    ['jump "없는장면"', /장면이 없습니다/],
  ];
  for (const [code, pattern] of cases) {
    const result = compileProject(inObject(code), { path: 'x.etp' });
    assert.equal(result.ok, false, code);
    assert.match(result.errors[0]!.message, pattern, code);
  }
});

test('되돌린 작품의 지워진 오브젝트 참조는 아이디를 그대로 들고 간다', () => {
  // Restore missing object IDs from placeholder names and report a notice.
  const result = compileProject(inObject('go "_missing_object_7o00"'), { path: 'x.etp' });
  assert.equal(result.ok, true);
  assert.equal(result.errors.length, 0);
  assert.match(result.notices[0]!.message, /'7o00' 오브젝트가 작품에 없습니다/);
  const thread = JSON.parse(result.project!.objects[0]!.script)[0];
  const locate = thread.find((block: { type: string }) => block.type === 'locate');
  assert.equal(locate.params[0], '7o00', '엔트리가 들고 있던 아이디 그대로여야 합니다');
});

test('없는 모양 · 소리 이름은 주의로 알려 준다', () => {
  // Unknown resource names remain runtime lookups and produce notices.
  const cases: Array<[string, RegExp]> = [
    ['play sound "없는소리"', /소리를 이 오브젝트에서 찾지 못했습니다/],
    ['costume = "없는모양"', /모양을 이 오브젝트에서 찾지 못했습니다/],
    ['say sound_duration("없는소리")', /'없는소리' 소리가 이 오브젝트에 없습니다/],
  ];
  for (const [code, pattern] of cases) {
    const result = compileProject(inObject(code), { path: 'x.etp' });
    assert.equal(result.ok, true, code);
    assert.match(result.notices[0]!.message, pattern, code);
  }
});

test('strict 는 주의를 경고로 올려서 알려 준다', () => {
  const source = inObject('costume = "없는모양"');
  const loose = compileProject(source, { path: 'x.etp' });
  const strict = compileProject(source, { path: 'x.etp', strict: true });

  assert.equal(strict.ok, true);
  assert.deepEqual(strict.notices, []);
  const promoted = strict.warnings.filter(
    (item) => !loose.warnings.some((kept) => kept.message === item.message),
  );
  assert.deepEqual(
    promoted.map((item) => item.message),
    loose.notices.map((item) => item.message),
  );
});

test('함수 중간의 return 은 값을 기록하고 함수 실행만 끝낸다', () => {
  const source = `function f(n):
  if n > 1:
    return 1
  end
  return 2
end`;
  const result = compileProject(source, { path: 'x.etp' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.match(result.project!.functions[0]!.content, /stop_object/);
});

test('문장 위의 주석이 그 블록의 엔트리 주석이 된다', () => {
  const { thread } = compileScript('# 앞으로 간다\nforward 10');
  assert.equal(thread[1].type, 'move_direction');
  assert.equal(thread[1].comment.value, '앞으로 간다');
  assert.equal(thread[1].comment.type, 'comment');
  assert.equal(thread[1].comment.isOpened, true);
});

test('같은 줄 뒤에 붙은 주석도 그 블록에 붙는다', () => {
  const { thread } = compileScript('x = 5  # 자리 잡기');
  assert.equal(thread[1].comment.value, '자리 잡기');
});

test('여러 줄 주석은 하나로 합쳐진다', () => {
  const { thread } = compileScript('# 첫 줄\n# 둘째 줄\nforward 1');
  assert.equal(thread[1].comment.value, '첫 줄\n둘째 줄');
});

test('이벤트 위의 주석은 이벤트 블록에 붙는다', () => {
  const source = `scene "s":
  object "o":
    # 시작할 때 하는 일
    when start do
      forward 1
    end
  end
end`;
  const { project } = compileProject(source, { path: 'x.etp' });
  const thread = JSON.parse(project!.objects[0].script)[0];
  assert.equal(thread[0].type, 'when_run_button_click');
  assert.equal(thread[0].comment.value, '시작할 때 하는 일');
});

test('문자열 안의 # 과 색상 리터럴은 주석이 아니다', () => {
  const { thread } = compileScript('say "# 우물정"\ndraw_color = #ff0000');
  assert.equal(thread[1].comment, undefined);
  assert.equal(thread[1].params[0].params[0], '# 우물정');
  assert.equal(thread[2].params[0], '#ff0000');
});

test('붙을 블록이 없는 주석은 그냥 사라진다', () => {
  const source = `# 파일 설명
scene "s":
  object "o":
    # 오브젝트 설명
    name "이름"
  end
end`;
  const { project, errors } = compileProject(source, { path: 'x.etp' });
  assert.deepEqual(errors, []);
  assert.equal(project!.objects[0].name, '이름');
});

test('useobject 는 불러온 조각을 오브젝트로 감싼다', () => {
  const files = {
    '/p/main.etp': 'scene "무대":\n  useobject "objects/별이.etp"\n  usetext "objects/점수판.etp"\nend',
    '/p/objects/별이.etp': 'name "별이"\ncostume 기본 "c.png" size 40 60\nx = -100\n\nwhen start do\n  say "안녕"\nend',
    '/p/objects/점수판.etp': 'text_content = "점수: 0"\nfont_size = 24',
  };
  const result = compileProject(files['/p/main.etp'], {
    path: '/p/main.etp',
    readFile: (target: string) => {
      const text = (files as Record<string, string>)[target];
      if (!text) throw new Error('없음');
      return text;
    },
  });
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.every(w => w.code === 'missing-asset'));

  const [sprite, textBox] = result.project!.objects;
  assert.equal(sprite.objectType, 'sprite');
  assert.equal(sprite.name, '별이');
  assert.equal(sprite.entity.x, -100);
  assert.equal(JSON.parse(sprite.script).length, 1);
  assert.equal(textBox.objectType, 'textBox');
  assert.equal(textBox.text, '점수: 0');
});

test('useobject 로 만든 오브젝트는 파일 이름으로 서로를 가리킨다', () => {
  const files = {
    '/p/main.etp': 'scene "무대":\n  useobject "objects/주인공.etp"\n  useobject "objects/적.etp"\nend',
    '/p/objects/주인공.etp': 'costume 기본 "a.png" size 10 10\n\nwhen start do\n  if touching("적"):\n    say "앗"\n  end\nend',
    '/p/objects/적.etp': 'costume 기본 "b.png" size 10 10',
  };
  const result = compileProject(files['/p/main.etp'], {
    path: '/p/main.etp',
    readFile: (target: string) => (files as Record<string, string>)[target]!,
  });
  assert.deepEqual(result.errors, []);
  const enemy = result.project!.objects[1];
  const thread = JSON.parse(result.project!.objects[0].script)[0];
  assert.equal(thread[1].params[0].type, 'reach_something');
  assert.equal(thread[1].params[0].params[1], enemy.id);
});

test('an object fragment cannot include itself through a nested use', () => {
  const files: Record<string, string> = {
    '/p/entry.etp': 'scene "s":\n  useobject "objects/hero.etp"\nend',
    '/p/objects/hero.etp': 'use "parts/props.etp"',
    '/p/objects/parts/props.etp': 'use "../hero.etp"',
  };
  const result = compileProject(files['/p/entry.etp']!, {
    path: '/p/entry.etp', strict: true, readFile: (file) => files[file]!,
  });
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0]!.message, /use 가 순환/);
  assert.equal(result.errors[0]!.file, '/p/objects/parts/props.etp');
});

test('declaration order keeps globals and object locals in the same Entry lookup order', () => {
  const compiled = compileProject(`var global_ = 1 order 4
list global_list = [2] order 2
object "o":
  var local_ = 3 order 1
  list local_list = [4] order 3
  when start do
    order front
  end
end`, { strict: true });
  assert.deepEqual(compiled.errors, []);
  assert.deepEqual(compiled.project!.variables.slice(0, 4).map((v) => v.name), ['local_', 'global_list', 'local_list', 'global_']);
  assert.equal(JSON.parse(compiled.project!.objects[0]!.script)[0][1].type, 'change_object_index');
  for (const order of [0, 1.5]) {
    const invalid = compileProject(`var n = 0 order ${order}`, { strict: true });
    assert.equal(invalid.ok, false);
    assert.match(invalid.errors[0]!.message, /order.*1 이상/);
  }
  const local = compileProject('function f():\n  var n = 0 order 1\nend', { strict: true });
  assert.match(local.errors[0]!.message, /함수 지역 변수.*order/);
});

test('native function headers keep their editor copy and assembly flags', () => {
  const { project, errors } = compileProject('function f(n):\n  say n\nend');
  assert.deepEqual(errors, []);
  const create = JSON.parse(project!.functions[0]!.content)[0][0];
  assert.equal(create.copyable, false);
  const label = create.params[0];
  assert.equal(label.copyable, false);
  let field = label;
  while (field.type !== 'function_field_string') field = field.params[1];
  assert.equal(field.copyable, false);
  assert.equal(field.assemble, false);
});

test('크기·길이를 적어도 누락된 파일을 알린다', () => {
  const declared = compileProject(`scene "s":
  object "o":
    costume 기본 "a.png" size 200 100
    sound 점프 "j.mp3" for 1.5
  end
end`, { path: 'x.etp' });
  assert.equal(declared.warnings.filter(w => w.code === 'missing-asset').length, 2);
  const object = declared.project!.objects[0];
  assert.deepEqual(object.sprite.pictures[0].dimension, { width: 200, height: 100 });
  assert.equal(object.sprite.sounds[0].duration, 1.5);

  const bare = compileProject(`scene "s":
  object "o":
    costume 기본 "a.png"
  end
end`, { path: 'x.etp' });
  assert.equal(bare.warnings.length, 1);
  assert.match(bare.warnings[0].message, /찾지 못해/);
});

test('scale_x = 값 은 컴파일러가 만든 함수를 부른다', () => {
  const { thread, project } = compileScript('scale_x = 50', {
    costumes: 'costume 기본 "a.png" size 100 100',
  });
  const setter = project!.functions.find((fn) => fn.content.includes('가로 비율 정하기'));
  assert.ok(setter, '가로 비율 정하기 함수가 만들어져야 합니다.');
  assert.equal(thread[1].type, `func_${setter.id}`);
  assert.equal(Number(thread[1].params[0].params[0]), 50);
  assert.equal(Number(thread[1].params[1].params[0]), 1);
  assert.deepEqual(verifyEntryProject(project!), []);
});

test('함수 안에서는 비율을 정할 수 없다고 알려 준다', () => {
  const result = compileProject(`function f():
  scale_x = 50
end
scene "s":
  object "o":
    when start do
      f()
    end
  end
end`, { path: 'x.etp' });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /함수 안에서 할 수 없습니다/);
});

const examples = ['examples/all_blocks.etp', 'examples/functions.etp'];

test('Entry 검증기는 참조 검사를 끄더라도 잘못 선택된 모양을 찾는다', () => {
  const result = compileProject('object "actor":\n  costume a "a.png" size 10 10\nend');
  const object = result.project!.objects[0]!;
  object.selectedPictureId = 'missing-picture';
  assert.ok(verifyEntryProject(result.project!, { references: false }).some(p => p.includes('selectedPictureId')));
  object.selectedPictureId = object.sprite.pictures[0]!.name;
  assert.ok(!verifyEntryProject(result.project!, { references: false }).some(p => p.includes('selectedPictureId')));
  object.selectedPictureId = '1';
  assert.ok(!verifyEntryProject(result.project!, { references: false }).some(p => p.includes('selectedPictureId')));
  object.selectedPictureId = '+1';
  assert.ok(verifyEntryProject(result.project!, { references: false }).some(p => p.includes('selectedPictureId')));
});
for (const example of examples) {
  test(`예제 컴파일: ${example}`, () => {
    const file = path.join(root, example);
    const result = compileProject(fs.readFileSync(file, 'utf-8'), { path: file });
    assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));
    const problems = verifyEntryProject(result.project!);
    assert.deepEqual(problems, [], problems.join('\n'));
  });
}

test('Entry 검증기는 손상된 project.json도 예외 대신 구체적인 문제로 돌려준다', () => {
  const missing = verifyEntryProject({} as never);
  assert.ok(missing.some((problem) => problem.includes("'objects' 항목이 없습니다")));
  assert.ok(missing.some((problem) => problem.includes("'expansionBlocks' 항목이 없습니다")));

  const wrong = verifyEntryProject({
    objects: {}, scenes: [], variables: [], messages: [], functions: [], tables: [],
    expansionBlocks: [], aiUtilizeBlocks: [], speed: 60, interface: {},
  } as never);
  assert.ok(wrong.some((problem) => problem.includes("'objects' 항목이 배열이 아닙니다")));

  const malformed = verifyEntryProject({
    objects: [null, { name: '깨진 오브젝트', sprite: { pictures: [null], sounds: {} },
      script: JSON.stringify([[{ id: 'b', type: 'move_x', params: {}, statements: null }]]) }],
    scenes: [null], variables: [null], messages: [null], functions: [null], tables: [null],
    expansionBlocks: [], aiUtilizeBlocks: [], speed: 60, interface: {},
  } as never);
  assert.ok(malformed.some((problem) => problem.includes("'objects[0]' 항목이 객체가 아닙니다")));
  assert.ok(malformed.some((problem) => problem.includes('sprite.pictures[0] 항목이 객체가 아닙니다')));
  assert.ok(malformed.some((problem) => problem.includes('sprite.sounds 가 배열이 아닙니다')));
  assert.ok(malformed.some((problem) => problem.includes('params 가 배열이 아닙니다')));
  assert.ok(malformed.some((problem) => problem.includes('statements 가 배열이 아닙니다')));
});

test('Entry 검증기는 배열 스크립트와 함수도 검사하고 손상된 저장값을 거절한다', () => {
  const { project } = compileScript('say value(3)', {
    before: 'function value(n):\n  return n + 1\nend',
  });
  const raw: any = structuredClone(project!);
  for (const object of raw.objects) object.script = JSON.parse(object.script);
  for (const fn of raw.functions) fn.content = JSON.parse(fn.content);
  assert.deepEqual(verifyEntryProject(raw), []);

  const script = raw.objects[0].script;
  for (const value of [undefined, null, '', 'null', '{}', {}]) {
    raw.objects[0].script = value;
    assert.ok(verifyEntryProject(raw).some((problem) => problem.includes('script')));
  }
  raw.objects[0].script = script;
  for (const value of [undefined, null, '', 'null', '{}', {}]) {
    raw.functions[0].content = value;
    assert.ok(verifyEntryProject(raw).some((problem) => problem.includes('content')));
  }
});

test('Entry 검증기는 매우 깊은 블록도 호출 스택을 넘치지 않고 검사한다', () => {
  const depth = 10_000;
  const open = Array.from({ length: depth }, (_, index) =>
    `{"id":"deep-${index}","x":0,"y":0,"type":"boolean_not","params":[null,`).join('');
  const leaf = '{"id":"leaf","x":0,"y":0,"type":"number","params":[1],"statements":[]}';
  const script = `[[${open}${leaf}${'],"statements":[]}'.repeat(depth)}]]`;
  const compiled = compileProject('object "actor":\nend');
  assert.ok(compiled.project);
  compiled.project.objects[0]!.script = script;
  const problems = verifyEntryProject(compiled.project);
  assert.ok(Array.isArray(problems));
});

test('Entry 검증기는 옛 값 함수 호출의 끝 null 아이콘 칸을 인자로 세지 않는다', () => {
  const { project, thread } = compileScript('say value(1)', {
    before: 'function value(n):\n  return n\nend',
  });
  const type = `func_${project!.functions[0]!.id}`;
  const find = (value: any): any => {
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = find(item);
        if (found) return found;
      }
    } else if (value && typeof value === 'object') {
      if (value.type === type) return value;
      return find(value.params) ?? find(value.statements);
    }
    return null;
  };
  const call = find(thread);
  assert.ok(call);
  call.params.push(null);
  project!.objects[0]!.script = JSON.stringify([thread]);
  assert.deepEqual(verifyEntryProject(project!), []);

  call.params.push(null);
  project!.objects[0]!.script = JSON.stringify([thread]);
  assert.ok(verifyEntryProject(project!).some((problem) => problem.includes('끝의 null 아이콘')));
});

test('.ent 묶음은 temp/project.json 을 담은 tar.gz 다', async () => {
  const file = path.join(root, 'examples/all_blocks.etp');
  const { project } = compileProject(fs.readFileSync(file, 'utf-8'), { path: file });
  const bundle = await makeEntryBundle(project!, []);
  assert.deepEqual([...bundle.subarray(0, 2)], [0x1f, 0x8b]);
  const tar = zlib.gunzipSync(bundle);

  assert.equal(tar.length % 512, 0);
  const name = tar.subarray(0, 100).toString('utf-8').replace(/\0+$/, '');
  assert.equal(name, 'temp/project.json');
  const size = parseInt(tar.subarray(124, 136).toString('utf-8').replace(/\0/g, '').trim(), 8);
  const content = tar.subarray(512, 512 + size).toString('utf-8');
  assert.deepEqual(JSON.parse(content).scenes.length, 3);
});

test('같은 소스는 항상 같은 결과로 컴파일된다', () => {
  const source = fs.readFileSync(path.join(root, 'examples/all_blocks.etp'), 'utf-8');
  const options = { path: path.join(root, 'examples/all_blocks.etp') };
  const first = compileProject(source, options).project;
  const second = compileProject(source, options).project;
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

const LOOSE_SOURCE = `project:
  title "느슨"
end

object "주인공":
  costume 기본 "없음.png" size 10 10
  when start do
    jump "없는장면"
    x += 1
  end
end`;

test('에러가 있어도 만들다 만 작품을 그대로 돌려주고, strict 를 주면 null 이다', () => {
  const strict = compileProject(LOOSE_SOURCE, { path: 'x.etp', strict: true });
  assert.equal(strict.ok, false);
  assert.equal(strict.project, null);

  const loose = compileProject(LOOSE_SOURCE, { path: 'x.etp' });
  assert.equal(loose.ok, false); // Loose mode still reports errors.
  assert.deepEqual(loose.errors.map((e) => e.message), strict.errors.map((e) => e.message));
  assert.ok(loose.project);

  // Keep valid statements after a failed jump.
  const script = JSON.parse(loose.project.objects[0].script);
  assert.deepEqual(script[0].map((block: any) => block.type), ['when_run_button_click', 'move_x']);
});

test('문법 에러는 작품 자체가 안 만들어져서 느슨한 실행으로도 내보낼 게 없다', () => {
  const result = compileProject('object "주인공":\n  when start do\n    x +=\n', { path: 'x.etp' });
  assert.equal(result.ok, false);
  assert.equal(result.project, null);
});

// Automatic parameter names omit labels; other names become labels before their slots.
function fieldChain(project: any, index = 0) {
  const chain = [];
  let node = JSON.parse(project.functions[index].content)[0][0].params[0];
  while (node && typeof node === 'object') {
    if (node.type === 'function_field_label') chain.push(`label:${node.params[0]}`);
    else if (node.type?.startsWith('function_field_')) chain.push(`param:${node.params[0]?.type.split('_')[0]}`);
    else break;
    node = node.params[1];
  }
  return chain;
}

test('자동 이름 매개변수는 라벨 없이, 이름 붙인 매개변수는 라벨을 달고 나간다', () => {
  const plain = compileProject('function 스폰(a, b):\n  say a\nend', { path: 'x.etp' });
  assert.deepEqual(fieldChain(plain.project), ['label:스폰', 'param:stringParam', 'param:stringParam']);

  const named = compileProject('function 스폰(a, 체력):\n  say 체력\nend', { path: 'x.etp' });
  assert.deepEqual(fieldChain(named.project),
    ['label:스폰', 'param:stringParam', 'label:체력', 'param:stringParam']);
});

function firstBlocks(source: string) {
  const { project } = compileProject(`scene "s":\n  object "o":\n${source}\n  end\nend`, { path: 'x.etp' });
  return { project, thread: JSON.parse(project!.objects[0].script)[0] };
}

test('판단 자리에는 값이 그대로 들어가 엔트리가 판단한다', () => {
  const { thread } = firstBlocks(`    var flag = false
    when start do
      if true then
        say "a"
      end
      if "살아있음" then
        say "b"
      end
      if 0 then
        say "c"
      end
      if flag then
        say "d"
      end
    end`);
  const conditions = thread.slice(1).map((block: any) => block.params[0]);
  assert.deepEqual(conditions.map((c: any) => c.type), ['True', 'text', 'number', 'get_variable']);
});

test('값 자리의 판단은 불리언 그대로이고, boolean_value 는 "TRUE"/"FALSE" 글자를 준다', () => {
  const { project, thread } = firstBlocks(`    var flag = true
    when start do
      flag = false
      flag = x > 3
      flag = boolean_value(x > 3)
    end`);
  assert.equal(project!.variables.find((v) => v.name === 'flag')!.value, true);

  const [, assignLiteral, assignCompare, assignText] = thread;
  assert.equal(assignLiteral.params[1].type, 'False');
  assert.equal(assignCompare.params[1].type, 'boolean_basic_operator');
  assert.equal(assignText.params[1].type, 'get_boolean_value');
  assert.equal(assignText.params[1].params[0].type, 'boolean_basic_operator');
});

test('wait until 은 값도 "~까지 기다리기" 로 만든다', () => {
  const { thread } = firstBlocks('    var flag = 0\n    when start do\n      wait until flag\n      wait flag\n    end');
  assert.equal(thread[1].type, 'wait_until_true');
  assert.equal(thread[1].params[0].type, 'get_variable');
  assert.equal(thread[2].type, 'wait_second');
});

test('wait 은 판단을 감싸지 않고 "~까지 기다리기" 로 남는다', () => {
  const { thread } = firstBlocks('    when start do\n      wait x > 3\n    end');
  assert.equal(thread[1].type, 'wait_until_true');
  assert.equal(thread[1].params[0].type, 'boolean_basic_operator');
});

test('매개변수 이름 뒤의 ? 는 엔트리 판단 칸이 된다', () => {
  const source = `function 스폰(a, 살았나?):
  if 살았나 then
    say a
  end
end
scene "s":
  object "o":
    when start do
      스폰("별이", x > 3)
      스폰("나무", true)
    end
  end
end`;
  const result = compileProject(source, { path: 'x.etp' });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));
  assert.deepEqual(verifyEntryProject(result.project!), []);

  assert.deepEqual(fieldChain(result.project),
    ['label:스폰', 'param:stringParam', 'label:살았나', 'param:booleanParam']);

  // Keep the boolean parameter directly instead of comparing it with TRUE text.
  const create = JSON.parse(result.project!.functions[0].content)[0][0];
  assert.match(create.statements[0][0].params[0].type, /^booleanParam_/);

  const [, compare, literal] = JSON.parse(result.project!.objects[0].script)[0];
  assert.equal(compare.params[1].type, 'boolean_basic_operator');
  assert.equal(literal.params[1].type, 'True');
});

test('색 자리에는 계산되는 값도 넣을 수 있다', () => {
  const { thread } = compileScript('var c = "#ff0000"\ndraw_color = c\nfont_color = join("#", "00ff00")', { kind: 'text' });
  const drawColor = thread.find((block: any) => block.type === 'set_color');
  const fontColor = thread.find((block: any) => block.type === 'text_change_font_color');
  assert.equal(drawColor.params[0].type, 'get_variable');
  assert.equal(fontColor.params[0].type, 'combine_something');
});

test('전역 함수가 쓴 오브젝트 로컬 변수는 그 오브젝트의 변수를 가리킨다', () => {
  const source = `scene "s":
  object "hero":
    costume c "${path.join(root, 'assets', 'a.png')}"
    when start do
      회복(10)
    end
  end
end

function 회복(양):
  체력 += 양
end

object "hero2":
  costume c2 "${path.join(root, 'assets', 'a.png')}"
  var 체력 = 50
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));

  const 체력 = result.project!.variables.find((v) => v.name === '체력');
  const hero2 = result.project!.objects.find((o) => o.name === 'hero2');
  assert.equal(체력!.object, hero2!.id);

  const body = JSON.parse(result.project!.functions[0].content)[0][0].statements[0];
  assert.equal(body[0].type, 'change_variable');
  assert.equal(body[0].params[0], 체력!.id);
});

test('같은 이름의 로컬 변수를 여러 오브젝트가 가지면 전역 함수에서 못 쓴다', () => {
  const source = `object "a":
  var 힘 = 1
end

object "b":
  var 힘 = 2
end

function 세기():
  힘 += 1
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.ok(result.errors.some((e) => /a, b 가 저마다 가진 지역 변수/.test(e.message)));
});

test('sound_speed 를 값으로 읽으면 get_sound_speed 가 된다', () => {
  const { thread } = compileScript('var a = sound_speed');
  assert.equal(sketch(thread[1].params[1]), 'get_sound_speed()');
});

test('전역 함수가 쓴 모양·소리 이름은 그걸 가진 오브젝트 것으로 풀린다', () => {
  const source = `scene "s":
  object "hero":
    costume 점프 "${path.join(root, 'assets', 'a.png')}"
    sound 점프음 "${path.join(root, 'assets', 'a.png')}"
    when start do
      바꾸기()
    end
  end
end

function 바꾸기():
  costume = "점프"
  play sound "점프음"
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, [], result.errors.map((e) => e.message).join('\n'));

  const hero = result.project!.objects.find((o) => o.name === 'hero');
  const [costume, sound] = JSON.parse(result.project!.functions[0].content)[0][0].statements[0];
  assert.equal(costume.type, 'change_to_some_shape');
  assert.equal(costume.params[0].params[0], hero!.sprite.pictures[0].id);
  assert.equal(sound.params[0].params[0], hero!.sprite.sounds[0].id);
});

test('여러 오브젝트가 같은 이름의 모양을 가지면 전역 함수는 이름 그대로 남긴다', () => {
  const source = `object "a":
  costume 점프 "${path.join(root, 'assets', 'a.png')}"
end

object "b":
  costume 점프 "${path.join(root, 'assets', 'a.png')}"
end

function 바꾸기():
  costume = "점프"
end`;
  const result = compileProject(source, { path: path.join(root, 'test.etp') });
  assert.deepEqual(result.errors, []);
  // Keep the resource name because Entry resolves it on the calling object.
  const [fn] = result.project!.functions;
  assert.match(fn.content, /"점프"/);
  assert.ok(!/get_pictures/.test(fn.content));
});


test('continue 는 이번 반복 건너뛰기, skip 은 판단 자리에 넣은 그 블록이 된다', () => {
  const source = `scene "s":
  object "o":
    when start do
      forever:
        continue
        skip
      end
    end
  end
end`;
  const { project, errors } = compileProject(source, { path: 'x.etp' });
  assert.deepEqual(errors, []);

  const script = JSON.parse(project!.objects[0]!.script);
  const [first, second] = script[0][1].statements[0];
  assert.equal(first.type, 'continue_repeat');
  // Wrap input loop control in not to skip without spending a frame.
  assert.equal(second.type, 'wait_until_true');
  assert.equal(second.params[0].type, 'boolean_not');
  assert.equal(second.params[0].params[1].type, 'continue_repeat');
});

test('names inherited from Object.prototype are not built-in values or calls', () => {
  for (const body of ['out = constructor', 'out = hasOwnProperty', 'out = toString(1)', 'out = valueOf(1)']) {
    const result = compileProject(`var out = 0\nobject "o":\n  when start do\n    ${body}\n  end\nend`);
    assert.ok(result.errors.length > 0, body);
  }
});

test('다른 오브젝트의 지역 변수와 리스트는 선언 위치와 복제 규칙을 알려 준다', () => {
  const source = `scene "s":
  object "reader":
    when start do
      say hp
      hp += 1
      in items add 2
      say items[1]
      say typo
    end
  end
  object "owner":
    var hp = 1
    list items = [1]
  end
end`;
  for (const checks of [true, false]) {
    const result = compileProject(source, { checks });
    assert.equal(result.errors.length, 5, JSON.stringify(result.errors));
    for (const error of result.errors.slice(0, 4)) {
      assert.match(error.message, /'owner'의 지역 (변수|리스트).*'reader'/);
      assert.match(error.help!, /복제본/);
      assert.equal(error.related?.[0]?.line, error.message.includes('hp') ? 12 : 13);
    }
    assert.match(result.errors[4]!.message, /선언되지 않은 이름 'typo'/);
    assert.ok(compileProject('var hp = 2\nlist items = [2]\nvar typo = 0\n' + source, { checks }).ok);
  }
});
