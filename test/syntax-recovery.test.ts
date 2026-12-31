import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from '@entropy/parser';
import { compileProject } from '@entropy/compiler';

test('independent syntax errors are reported together without compiling a partial AST', () => {
  const source = 'object "o":\n  when start do\n    say (1 + )\n    say (2 + )\n  end\nend';
  const result = parse(source);
  assert.equal(result.ok, false);
  assert.equal(result.ast, null);
  assert.deepEqual(result.errors.map(error => error.line), [3, 4]);
  for (const error of result.errors) assert.match(error.detail!, /\^/);
  const compiled = compileProject(source);
  assert.equal(compiled.project, null);
  assert.equal(compiled.errors.length, 2);
  assert.equal(parse('var good = 1').ok, true, 'recovery state must reset between calls');
});

test('independent unreadable characters are all reported at their own locations', () => {
  const result = parse('var a = 1;\nvar b = 2;');
  assert.equal(result.ok, false);
  assert.deepEqual(result.errors.map(error => error.line), [1, 2]);
  assert.ok(result.errors.every(error => error.message.includes('읽을 수 없는 글자')));
});

test('a syntax error is reported at the mistake, with what to write', () => {
  const cases: [source: string, line: number, column: number, message: RegExp, help?: RegExp][] = [
    ['when start do\n  say ((\nend', 2, 8, /괄호를 닫지 않았습니다/],
    ['when start do\n  say (1 + 2\n  show\nend', 2, 7, /괄호를 닫지 않았습니다/],
    ['list a = [1, 2\nwhen start do\nend', 1, 10, /\] 가 빠졌습니다/],
    ['when start do\n  show\n  show)\nend', 3, 7, /짝이 없는 괄호/],
    ['when start do\n  say (1 + )\nend', 2, 12, /\) 앞에 값이 빠졌습니다/],
    ['when start do\n  say "hi\nend', 2, 7, /따옴표를 닫지 않았습니다/],
    ['when start\n  show\nend', 1, 11, /줄 끝에 do 가 빠졌습니다/],
    ['when start do\n  if x == 1\n    show\n  end\nend', 2, 12, /줄 끝에 then 이 빠졌습니다/],
    ['when start do\n  if x = 1 then\n    show\n  end\nend', 2, 8, /= 대신 ==/],
    ['when start do\n  if 1 < 2 then\n    show\nend\nwhen start do\nend', 2, 3, /닫는 end 가 없습니다/],
    ['when start do\n  show\n', 1, 1, /닫는 end 가 없습니다/],
    ['when start do\n  show\nend\nend', 4, 1, /짝이 없는 end/],
    ['when start do\n  fowrard 10\nend', 2, 3, /모르는 명령입니다: fowrard/, /forward/],
    ['when start do\n  hello\nend', 2, 3, /모르는 명령입니다: hello/, /hello\(\)/],
    ['when start do\n  = 3\n  foo = bar + 1\nend', 2, 3, /= 앞에 변수 이름이 빠졌습니다/],
    ['when start do\n  3\n  foo[1] = 2\n  foo()\nend', 2, 3, /값만 있고 명령이 없습니다: 3/, /이름 = 3/],
    ['when start do\n  변수 =\n  foo = 1\nend', 2, 7, /줄 끝에 값이 빠졌습니다/],
    ['when start do\n  move\n  foo += 1\nend', 2, 7, /줄 끝에 값이 빠졌습니다/],
    ['when foo do\n  show\nend', 1, 6, /when 뒤에 쓸 수 없는 말/, /signal/],
  ];
  for (const [source, line, column, message, help] of cases) {
    const { errors } = parse(source, { startRule: 'ObjectFragment', validate: false });
    assert.equal(errors.length, 1, source);
    assert.deepEqual([errors[0]!.line, errors[0]!.column], [line, column], source);
    assert.match(errors[0]!.message, message);
    assert.ok(errors[0]!.endOffset! >= errors[0]!.offset);
    if (help) assert.match(errors[0]!.help!, help);
  }
});
