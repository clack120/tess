import test from 'node:test';
import assert from 'node:assert/strict';
import { compileProject } from '@entropy/compiler';
import { Vm } from '@entropy/vm';

function vmFor(source: string): Vm {
  const result = compileProject(source);
  assert.deepEqual(result.errors, []);
  const vm = new Vm(); vm.load(result.project as never); vm.start(); vm.tick();
  return vm;
}
async function finish(vm: Vm, stopped: void | Promise<void>) {
  for (let i = 0; i < 30 && vm.state === 'stopping'; i++) {
    vm.flushFunctionCalls(); await Promise.resolve();
  }
  assert.equal(vm.state, 'stop');
  await stopped;
}
const nested = `var out = 0
var calls = 0
function next_():
 calls += 1
 return calls
end
function inner():
 wait 10
 return next_()
end
function outer():
 return inner()
end
object "actor":
 when start:
  out = outer()
 end
end`;

test('stop evaluates nested returns but never resumes the enclosing block', async () => {
  const vm = vmFor(nested);
  const changes: string[] = [];
  const change = vm.ops.changeVariable;
  vm.ops.changeVariable = (...args) => { changes.push(vm.state); return change(...args); };
  const stopped = vm.stop();
  assert.equal(vm.state, 'stopping');
  await finish(vm, stopped);
  assert.deepEqual(changes, ['stopping', 'stopping']);
  assert.equal(Number(vm.variables.find(v => v.name === 'calls')!.value), 0);
  assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), 0);
  assert.deepEqual(vm.errors, []);
  vm.start(); vm.tick();
  assert.equal(vm.state, 'run');
});

test('direct restart during stop leaves the pending stop in charge', async () => {
  const vm = vmFor(nested.replace('wait 10', 'wait 0.2'));
  const stopped = vm.stop();
  assert.equal(vm.state, 'stopping');
  vm.start();
  assert.equal(vm.state, 'run');
  for (let i = 0; i < 50 && vm.state !== 'stop'; i++) {
    vm.tick(50, false); vm.flushFunctionCalls(); await Promise.resolve();
  }
  assert.equal(vm.state, 'stop');
  await stopped;
  assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), 0);
});

test('stop waits for a nested external promise and skips its remaining body', async () => {
  let resolve!: () => void;
  const gate = new Promise<void>(done => { resolve = done; });
  const source = `var out = 0
var body = 0
function inner():
 ai_predict("x")
 body = 1
 return 7
end
function outer():
 return inner()
end
object "actor":
 when start:
  out = outer()
 end
end`;
  const project = compileProject(source);
  assert.deepEqual(project.errors, []);
  const vm = new Vm();
  vm.load(project.project as never);
  vm.textLearning = { predict: () => gate } as never;
  vm.start(); vm.tick();
  const stopped = vm.stop();
  assert.equal(vm.state, 'stopping');
  vm.flushFunctionCalls();
  assert.equal(vm.state, 'stopping');
  resolve();
  await Promise.resolve(); await Promise.resolve();
  await finish(vm, stopped);
  assert.equal(Number(vm.variables.find(v => v.name === 'body')!.value), 0);
  assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), 0);
  assert.deepEqual(vm.errors, []);
});

test('a nested external failure during stop is reported without resuming the caller', async () => {
  let reject!: (error: Error) => void;
  const gate = new Promise<void>((_, fail) => { reject = fail; });
  const project = compileProject(`var out = 0
function inner():
 ai_predict("x")
 return 7
end
object "actor":
 when start:
  out = inner()
 end
end`);
  assert.deepEqual(project.errors, []);
  const vm = new Vm(); vm.load(project.project as never);
  vm.textLearning = { predict: () => gate } as never;
  vm.start(); vm.tick();
  const stopped = vm.stop();
  reject(new Error('prediction failed'));
  await finish(vm, stopped);
  assert.equal(vm.errors.length, 1);
  assert.match(vm.errors[0]!.message, /prediction failed/);
  assert.equal(Number(vm.variables.find(v => v.name === 'out')!.value), 0);
});

test('an invalid return during stopping is reported and does not resume the caller', async () => {
  const vm = vmFor(`var out = 0
function inner():
 wait 10
 return "x"[9]
end
object "actor":
 when start:
  out = inner()
 end
end`);
  const stopped = vm.stop();
  await finish(vm, stopped);
  assert.equal(vm.errors.length, 1);
  assert.equal(vm.errors[0]!.blockType, 'char_at');
  assert.equal(Number(vm.variables[0]!.value), 0);
});

test('an asynchronous reporter in a stopped return finishes without resuming the caller', async () => {
  const learning = { type: 'cluster', isActive: true, url: 'learning/models/u/m/1',
    trainParam: { k: 1 }, result: { centroids: [[5]] } };
  const vm = vmFor(`project:
 learning_json ${JSON.stringify(JSON.stringify(learning))}
end
var out = 0
function inner():
 wait 10
 return ai_cluster(5)
end
object "actor":
 when start:
  out = inner()
 end
end`);
  const stopped = vm.stop();
  await finish(vm, stopped);
  assert.equal(Number(vm.variables[0]!.value), 0);
  assert.deepEqual(vm.errors, []);
});
