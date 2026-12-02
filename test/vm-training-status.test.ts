import test from 'node:test';
import assert from 'node:assert/strict';
import { Vm } from '@entropy/vm';
import { compileProject } from '@entropy/compiler';
import { decompileProject } from '@entropy/decompiler';
import { createOps } from '../packages/vm/src/runtime/ops.ts';

const block = (id: string, type: string, params: unknown[] = []) => ({ id, type, params, statements: [] });

test('training status follows the available Entry module type and active state', () => {
  const vm = new Vm();
  for (const [learning, expected] of [
    [{ type:'cluster', isActive:true, url:'learning/models/u/m/1' }, true],
    [{ type:'number', url:'learning/models/u/m/1' }, true],
    [{ type:'number' }, undefined],
    [{ type:'cluster', isActive:false }, undefined],
    [{ type:'number', isActive:false }, undefined],
    [{ type:'regression' }, undefined],
    [undefined, undefined],
  ] as const) {
    vm.load({ scenes:[{id:'s',name:'s'}], variables:[], messages:[], functions:[], objects:[], learning } as never);
    assert.equal(createOps(vm).learningTrained(), expected);
  }
});

test('training status compiles, runs and round-trips; retraining stays unsupported', () => {
  const source = `project:\n learning_json ${JSON.stringify(JSON.stringify({type:'cluster',isActive:true,url:'learning/models/u/m/1'}))}\nend\nvar out = 0\nobject "cat":\n when start:\n  if ai_is_trained():\n   out = 1\n  end\n end\nend\n`;
  const compiled = compileProject(source);
  assert.deepEqual(compiled.errors, []);
  const decoded = decompileProject(compiled.project as never, [], {inline:true});
  assert.match(decoded.source, /ai_is_trained\(\)/);
  const rebuilt = compileProject(decoded.source);
  assert.deepEqual(rebuilt.errors, []);
  const vm = new Vm(); vm.load(rebuilt.project as never); vm.start(); vm.tick();
  assert.equal(vm.variables[0]!.value, '1');
  assert.equal(vm.unknownBlocks.size, 0);
  const unsupported = new Vm();
  unsupported.load({ scenes:[{id:'s',name:'s'}], variables:[], messages:[], functions:[], objects:[{id:'o',name:'o',scene:'s',entity:{},script:[[block('start','when_run_button_click'),block('train','retrain_model')]]}] } as never);
  assert.equal(unsupported.unknownBlocks.get('retrain_model'), 1);
});
