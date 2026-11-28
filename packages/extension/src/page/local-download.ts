import { createLocalArchive } from './local-archive.ts';
import type { EntryWork } from './entry-project.ts';
import { LOCAL_DOWNLOAD_STYLE } from './local-download-style.ts';
import { readEntryPageState } from './signed-in.ts';

const NATIVE_EXPORT = '#common_srch [value="exportProjectData"]';

export function isLocalDownload(target: Element): boolean {
  return target.closest(NATIVE_EXPORT) !== null;
}

function saveMenu(): HTMLButtonElement | undefined {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('#common_srch button')).find(button =>
    Array.from(button.querySelectorAll('span')).some(span => span.textContent?.trim() === 'save'));
}

function downloadName(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\.ent$/i, '') || '작품';
}

function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.download = name; link.href = url; link.hidden = true;
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function installLocalDownload(
  readProject: (signal: AbortSignal, progress: (done: number, total: number) => void) => EntryWork | false | Promise<EntryWork | false>,
  enabled: () => boolean,
  nativeSave: (action: HTMLElement, requestCopy: boolean) => EntryWork | void = action => action.click(),
): () => void {
  let running: AbortController | null = null;
  let allowingNative = false;
  let panel: HTMLDivElement | null = null;
  let backdrop: HTMLDivElement | null = null;
  let previousFocus: HTMLElement | null = null;
  const close = (returnFocus = true) => {
    backdrop?.remove(); backdrop = null; panel = null;
    if (returnFocus && previousFocus?.isConnected) previousFocus.focus();
  };
  const start = (nativeAction: HTMLElement) => {
    if (running) { panel?.focus(); return; }
    close();
    previousFocus = document.activeElement as HTMLElement | null;
    backdrop = document.createElement('div'); backdrop.className = 'entropy-local-download-backdrop';
    const style = document.createElement('style'); style.textContent = LOCAL_DOWNLOAD_STYLE;
    panel = document.createElement('div'); panel.className = 'entropy-local-download';
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'entropy-local-download-title'); panel.tabIndex = -1;
    const title = document.createElement('h2'); title.className = 'entropy-local-title';
    title.id = 'entropy-local-download-title'; title.textContent = '내 컴퓨터에 저장';
    const caption = document.createElement('p'); caption.className = 'entropy-local-caption';
    caption.textContent = '엔트리 서버에서 받거나 브라우저에서 .ent 파일을 만들 수 있습니다.';
    const status = document.createElement('p'); status.className = 'entropy-local-status'; status.setAttribute('role', 'status');
    status.hidden = true;
    const progress = document.createElement('progress'); progress.setAttribute('aria-label', '저장 진행률'); progress.hidden = true;
    const detail = document.createElement('p'); detail.className = 'entropy-local-error'; detail.hidden = true;
    const hint = document.createElement('p'); hint.className = 'entropy-local-hint'; hint.hidden = true;
    const actions = document.createElement('div'); actions.className = 'entropy-local-actions';
    const requestLabel = document.createElement('label'); requestLabel.className = 'entropy-local-request';
    const requestCopy = document.createElement('input'); requestCopy.type = 'checkbox';
    requestLabel.append(requestCopy, ' 서버 요청 JSON도 저장');
    const button = (label: string) => {
      const node = document.createElement('button'); node.type = 'button';
      node.className = 'entropy-local-button'; node.textContent = label;
      return node;
    };
    const cancel = button('닫기');
    cancel.onclick = () => { if (running) running.abort(); else close(); };
    const server = button('엔트리 서버에서 받기');
    server.onclick = async () => {
      server.disabled = true;
      const dialog = panel;
      if (!nativeAction.isConnected) {
        saveMenu()?.click();
        await new Promise<void>(resolve => setTimeout(resolve, 0));
      }
      if (panel !== dialog) return;
      const action = nativeAction.isConnected ? nativeAction : document.querySelector<HTMLElement>(NATIVE_EXPORT);
      if (!action) {
        server.disabled = false;
        status.hidden = false; status.textContent = '저장 메뉴를 다시 열어주세요.';
        return;
      }
      allowingNative = true;
      try {
        const content = nativeSave(action, requestCopy.checked);
        if (requestCopy.checked && content) {
          const body = JSON.stringify({ content, name: content.name });
          saveBlob(new Blob([body], { type: 'application/json' }), `${downloadName(content.name)}-download.json`);
        }
      } finally { allowingNative = false; close(false); }
    };
    const local = button('브라우저에서 만들기');
    local.classList.add('entropy-local-primary');
    actions.append(requestLabel, cancel, server, local); panel.append(title, caption, status, progress, detail, hint, actions);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel.click(); }
      if (event.key === 'Tab') {
        const buttons = [...actions.querySelectorAll<HTMLElement>('button:not(:disabled):not([hidden]), label:not([hidden]) input')];
        const target = event.shiftKey ? buttons.at(-1) : buttons[0];
        if (document.activeElement === panel || document.activeElement === (event.shiftKey ? buttons[0] : buttons.at(-1))) {
          event.preventDefault(); target?.focus();
        }
      }
    });
    backdrop.append(style, panel); (document.body ?? document.documentElement).append(backdrop); panel.focus();
    const downloadLocal = async () => {
      if (running || server.disabled) return;
      const controller = new AbortController(); running = controller;
      local.hidden = true; server.hidden = true; requestLabel.hidden = true; cancel.textContent = '저장 취소';
      caption.hidden = true; detail.hidden = true; hint.hidden = true;
      status.hidden = false; status.textContent = '작품 정보를 준비하는 중입니다.'; status.setAttribute('role', 'status');
      progress.hidden = false; progress.removeAttribute('value');
      if (nativeAction.isConnected) saveMenu()?.click();
      cancel.focus();
      try {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        controller.signal.throwIfAborted();
        let preparedAt = 0;
        const exported = await readProject(controller.signal, (done, total) => {
          const now = performance.now(); if (done !== total && now - preparedAt < 100) return; preparedAt = now;
          status.textContent = `작품 정보 준비 중 · ${done.toLocaleString()} / ${total.toLocaleString()}`;
          progress.max = Math.max(1, total); progress.value = done;
        });
        controller.signal.throwIfAborted();
        if (!exported) throw new Error('저장할 작품을 읽지 못했습니다.');
        const state = readEntryPageState();
        const saved = state?.workspace?.project;
        const name = saved?.name || document.querySelector<HTMLInputElement>('#common_srch input[maxlength="30"]')?.value
          || exported.name || '작품';
        const parent = saved?.id ?? (window as any).Entry?.projectId;
        const accountId = state?.common?.user?.id;
        const project = {
          ...exported, name,
          isPracticalCourse: !!(window as any).EntryStatic?.isPracticalCourse,
          parent, origin: saved?.parent?.id || parent,
          user: typeof accountId === 'string' && /^[a-f0-9]{24}$/i.test(accountId) ? accountId : undefined,
        };
        status.textContent = '작품 파일을 만드는 중입니다.'; progress.removeAttribute('value');
        let reported = 0;
        const blob = await createLocalArchive(project, controller.signal, (done, total) => {
          const now = performance.now();
          if (done !== total && now - reported < 100) return;
          reported = now;
          progress.max = Math.max(1, total); progress.value = done;
          status.textContent = done === total ? '파일을 마무리하는 중입니다.' : `미디어 파일 준비 중 · ${done.toLocaleString()} / ${total.toLocaleString()}`;
        });
        controller.signal.throwIfAborted();
        saveBlob(blob, `${downloadName(project.name)}.ent`);
        close();
      } catch (error) {
        if (controller.signal.aborted) close();
        else {
          status.textContent = '저장을 완료하지 못했습니다.'; status.setAttribute('role', 'alert');
          progress.hidden = true;
          detail.textContent = error instanceof Error ? error.message : String(error); detail.hidden = false;
          hint.textContent = '아래 버튼으로 다시 시도하거나 창을 닫을 수 있습니다.'; hint.hidden = false;
          cancel.textContent = '닫기';
          local.textContent = '다시 시도'; local.hidden = false; server.hidden = false; requestLabel.hidden = false; local.focus();
        }
      } finally { if (running === controller) running = null; }
    };
    local.onclick = () => { void downloadLocal(); };
  };
  const click = (event: MouseEvent) => {
    if (allowingNative || !enabled() || !(event.target instanceof Element)) return;
    const action = event.target.closest<HTMLElement>(NATIVE_EXPORT);
    if (!action) return;
    event.preventDefault(); event.stopImmediatePropagation();
    start(action);
  };
  const abort = () => { running?.abort(); close(); };
  document.addEventListener('click', click, true);
  window.addEventListener('pagehide', abort);
  return () => { abort(); document.removeEventListener('click', click, true); window.removeEventListener('pagehide', abort); };
}
