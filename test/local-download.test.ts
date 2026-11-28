import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { isLocalDownload } from '../packages/extension/src/page/local-download.ts';

test('the native local-save action is identified by its action ID, across translated labels', t => {
  const dom = new JSDOM('<div id="common_srch"><div value="exportProjectData"><span>Save to my computer</span></div><div value="saveProject">저장하기</div></div><div value="exportProjectData">project text</div>');
  t.after(() => dom.window.close());
  const document = dom.window.document;
  assert.equal(isLocalDownload(document.querySelector('span')!), true);
  assert.equal(isLocalDownload(document.querySelector('[value="saveProject"]')!), false);
  assert.equal(isLocalDownload(document.body.lastElementChild!), false);
});

test('the server choice opens the native action once, including after the dropdown is replaced', async t => {
  const dom = new JSDOM('<div id="common_srch"><button><span>save</span></button><div value="exportProjectData">Save</div></div>');
  const previous = { window: globalThis.window, document: globalThis.document, Element: globalThis.Element };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element });

  const { installLocalDownload } = await import('../packages/extension/src/page/local-download.ts');
  const header = document.querySelector('#common_srch')!;
  const first = header.querySelector<HTMLElement>('[value="exportProjectData"]')!;
  let calls = 0;
  first.onclick = () => { calls++; };
  const dispose = installLocalDownload(() => {
    assert.fail('The server action must use Entry’s exporter');
  }, () => true);
  t.after(() => { dispose(); Object.assign(globalThis, previous); dom.window.close(); });

  first.click();
  assert.equal(calls, 0);
  const serverButton = () => [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')]
    .find(button => button.textContent === '엔트리 서버에서 받기')!;
  serverButton().click();
  assert.equal(calls, 1);
  assert.equal(document.querySelector('[role=dialog]'), null);

  first.click();
  first.remove();
  header.querySelector('button')!.onclick = () => {
    const replacement = document.createElement('div');
    replacement.setAttribute('value', 'exportProjectData');
    replacement.onclick = () => { calls++; };
    header.append(replacement);
  };
  serverButton().click();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(calls, 2);
  assert.equal(document.querySelector('[role=dialog]'), null);
});
