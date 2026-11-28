import type { EntropyHandle } from './boot.ts';
import type { Entity, Target } from '../runtime/model.ts';

const ROW = 28;
const STYLE = `
.entropy-inspector { container-type:inline-size; --ti-accent:var(--inspector-accent,#a21f5d); --ti-line:var(--inspector-line,#20283820); --ti-soft:var(--inspector-soft,#a21f5d10); --ti-muted:var(--inspector-muted,#585f6b); box-sizing:border-box; display:flex; flex-direction:column; width:100%; min-width:0; min-height:180px; max-height:calc(100vh - 16px); margin:0 0 10px; border:1px solid var(--ti-line); border-radius:9px; background:var(--inspector-surface,#fcfdff); box-shadow:0 5px 18px #17213a14; color:var(--inspector-text,#20242c); color-scheme:var(--inspector-scheme,light); font:13px/1.4 system-ui,sans-serif; text-align:left; overflow:hidden; }
.entropy-inspector[hidden] { display:none!important; }
.entropy-inspector .ti-head { display:flex; align-items:center; gap:5px; flex:none; min-height:36px; padding:3px 7px 3px 11px; border-bottom:1px solid var(--ti-line); cursor:grab; user-select:none; touch-action:none; }
.entropy-inspector .ti-head strong { flex:1; font-size:13px; font-weight:700; letter-spacing:-.01em; }
.entropy-inspector .ti-head button { width:27px; height:27px; padding:0; border:0; font-size:15px; }
.entropy-inspector summary { cursor:pointer; padding:5px 7px; overflow-wrap:anywhere; }
.entropy-inspector .ti-body { display:flex; flex:1 1 auto; flex-direction:column; min-height:0; padding:0 9px 7px; overflow:hidden; }
.entropy-inspector .ti-tools { display:flex; flex:none; flex-wrap:wrap; gap:5px; align-items:center; padding:8px 0; border-bottom:1px solid var(--ti-line); }
.entropy-inspector button, .entropy-inspector .ti-menu > summary { padding:4px 8px; border:1px solid var(--ti-line); border-radius:5px; background:transparent; color:inherit; font:inherit; cursor:pointer; }
.entropy-inspector button:hover, .entropy-inspector button[aria-pressed=true] { border-color:var(--ti-accent); background:var(--ti-soft); color:var(--ti-accent); }
.entropy-inspector :focus-visible { outline:2px solid var(--ti-accent); outline-offset:1px; }
.entropy-inspector .ti-menu { margin-left:auto; position:relative; }
.entropy-inspector .ti-menu > summary { list-style:none; }
.entropy-inspector .ti-menu > summary::-webkit-details-marker { display:none; }
.entropy-inspector .ti-actions { position:absolute; top:calc(100% + 4px); right:0; z-index:3; display:grid; gap:4px; min-width:max-content; padding:5px; border:1px solid var(--ti-line); border-radius:6px; background:var(--inspector-surface,#fcfdff); box-shadow:0 4px 12px #0003; }
.entropy-inspector .ti-actions button { text-align:left; }
.entropy-inspector label { display:flex; align-items:center; gap:5px; cursor:pointer; }
.entropy-inspector input { margin:0; }
.entropy-inspector .ti-status { flex:none; margin:5px 1px; color:var(--ti-muted); font-size:11px; font-variant-numeric:tabular-nums; }
.entropy-inspector .ti-path { display:flex; align-items:center; gap:6px; min-height:25px; padding-bottom:3px; }
.entropy-inspector .ti-path strong { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.entropy-inspector .ti-path button { flex:none; padding:2px 6px; }
.entropy-inspector .ti-content { display:flex; flex:1 1 auto; flex-direction:column; min-height:0; }
.entropy-inspector .ti-tree { flex:1 1 auto; min-height:0; max-height:310px; overflow:auto; overscroll-behavior:contain; }
.entropy-inspector .ti-target[hidden] { display:none; }
.entropy-inspector .ti-target > summary { display:flex; align-items:center; gap:4px; padding:0; }
.entropy-inspector .ti-target > summary::before { content:'▸'; width:12px; flex:none; }
.entropy-inspector .ti-target[open] > summary::before { content:'▾'; }
.entropy-inspector .ti-target.ti-no-clones > summary::before { visibility:hidden; }
.entropy-inspector .ti-entity { flex:1; min-width:0; width:100%; height:28px; border:0; padding:3px 7px; text-align:left; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; background:transparent; }
.entropy-inspector .ti-entity[aria-pressed=true] { background:var(--ti-soft); box-shadow:inset 2px 0 var(--ti-accent); color:var(--ti-accent); font-weight:650; }
.entropy-inspector .ti-clones { position:relative; margin-left:18px; }
.entropy-inspector .ti-clone-space { position:relative; }
.entropy-inspector .ti-clone-space > button { position:absolute; left:0; }
.entropy-inspector .ti-info { flex:0 0 auto; min-width:0; max-height:54%; overflow:auto; border-top:1px solid var(--ti-line); }
.entropy-inspector .ti-info > summary { padding:4px; color:var(--ti-accent); font-weight:650; }
.entropy-inspector .ti-values { display:grid; grid-template-columns:auto minmax(0,1fr); gap:2px 9px; margin:0; padding:2px 5px; font-size:12px; }
.entropy-inspector .ti-values dt { color:var(--ti-muted); }
.entropy-inspector .ti-values dd { margin:0; font-variant-numeric:tabular-nums; overflow-wrap:anywhere; white-space:pre-line; }
.entropy-inspector .ti-pick-hint { margin:4px 0; color:var(--ti-accent); }
@container (min-width:480px) {
  .entropy-inspector .ti-content { flex-direction:row; }
  .entropy-inspector .ti-tree { max-height:none; }
  .entropy-inspector .ti-info { flex:0 0 47%; max-height:none; border-top:0; border-left:1px solid var(--ti-line); padding-left:6px; }
}
.entropy-inspector .ti-resize { flex:none; height:16px; cursor:ns-resize; touch-action:none; display:grid; place-items:center; }
.entropy-inspector .ti-resize::after { content:''; width:36px; height:3px; border-radius:2px; background:#9aa4b5; }
.entropy-inspector .ti-resize:hover { background:#b8216824; }
.entropy-inspector.ti-floating { position:absolute; right:8px; top:8px; z-index:20; width:min(340px,calc(100% - 16px)); margin:0; max-height:calc(100% - 16px); }
.entropy-inspector.ti-detached { position:fixed; z-index:2147483646; width:min(340px,calc(100vw - 16px)); max-height:calc(100vh - 16px); }
.ti-picking :is(canvas, .entropy-cover, .entropy-cover button) { cursor:crosshair!important; }
`;

interface Branch {
  target: Target;
  root: HTMLDetailsElement;
  label: HTMLButtonElement;
  space: HTMLDivElement;
  rows: HTMLButtonElement[];
}

interface InspectorOptions {
  dock?: () => HTMLElement | null;
  details?: (entity: Entity | null) => void;
}

// Recycle clone rows and refresh only while the panel is visible.
export function mountInspector(player: HTMLElement, live: EntropyHandle, options: InspectorOptions = {}) {
  const { vm, renderer } = live;
  const panel = document.createElement('section');
  panel.hidden = true;
  panel.className = 'entropy-inspector';
  const style = document.createElement('style');
  style.textContent = STYLE;
  panel.appendChild(style);
  const title = document.createElement('header'); title.className = 'ti-head';
  const name = document.createElement('strong'); name.textContent = '디버그'; title.appendChild(name);
  panel.appendChild(title);
  const body = document.createElement('div'); body.className = 'ti-body'; panel.appendChild(body);
  const tools = document.createElement('div'); tools.className = 'ti-tools'; body.appendChild(tools);
  const button = (label: string, action: () => void, parent: HTMLElement) => {
    const node = document.createElement('button'); node.type = 'button'; node.textContent = label;
    node.onclick = action; parent.appendChild(node); return node;
  };
  const pickButton = button('무대에서 선택', () => setPicking(!picking), tools);
  pickButton.setAttribute('aria-pressed', 'false');
  let showBounds = false;
  const bounds = button('전체 경계', () => {
    showBounds = !showBounds;
    bounds.setAttribute('aria-pressed', String(showBounds));
    highlight();
  }, tools);
  bounds.setAttribute('aria-pressed', 'false');
  bounds.title = '파랑은 원본, 초록은 클론, 주황은 회전 윤곽';
  const menu = document.createElement('details'); menu.className = 'ti-menu';
  const menuLabel = document.createElement('summary'); menuLabel.textContent = '⋯';
  menuLabel.setAttribute('aria-label', '디버그 메뉴'); menuLabel.title = '디버그 메뉴';
  const actions = document.createElement('div'); actions.className = 'ti-actions';
  menu.append(menuLabel, actions); tools.appendChild(menu);
  menu.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !menu.contains(event.relatedTarget)) menu.open = false;
  });
  const action = (label: string, run: () => void) => button(label, () => { menu.open = false; run(); }, actions);
  action('선택 해제', () => { selected = null; hovered = null; update(); });
  if (options.details) action('변수·블록·오류', () => { setPicking(false); options.details?.(selected); });
  else action('현재 상태', () => live.inspect());
  action('진단 파일 저장', () => live.downloadDiagnostics());
  const status = document.createElement('p'); status.className = 'ti-status'; body.appendChild(status);
  const path = document.createElement('div'); path.className = 'ti-path'; body.appendChild(path);
  const sceneBack = button('장면으로', () => setFocus(null), path); sceneBack.hidden = true;
  const pathName = document.createElement('strong'); path.appendChild(pathName);
  const focusButton = button('이 오브젝트만', () => { if (selected) setFocus(selected.target); }, path);
  focusButton.hidden = true;
  const hint = document.createElement('p'); hint.className = 'ti-pick-hint';
  hint.textContent = '무대에서 오브젝트를 클릭하세요.'; hint.hidden = true; body.appendChild(hint);
  const content = document.createElement('div'); content.className = 'ti-content'; body.appendChild(content);
  const tree = document.createElement('div'); tree.className = 'ti-tree';
  tree.setAttribute('aria-label', '현재 장면의 오브젝트와 클론'); content.appendChild(tree);
  const info = document.createElement('details'); info.className = 'ti-info'; info.open = true; info.hidden = true;
  const infoName = document.createElement('summary'); info.appendChild(infoName);
  const properties = document.createElement('dl'); properties.className = 'ti-values'; info.appendChild(properties);
  const values = ['위치', '회전', '크기', '배율', '표시', '불투명도', '모양', '실행 스레드', 'ID'].map(label => {
    const term = document.createElement('dt'); term.textContent = label;
    const value = document.createElement('dd'); properties.append(term, value); return value;
  });
  content.appendChild(info);
  const heightHandle = document.createElement('div'); heightHandle.className = 'ti-resize';
  heightHandle.setAttribute('role', 'separator'); heightHandle.setAttribute('aria-orientation', 'horizontal');
  heightHandle.setAttribute('aria-label', '디버거 높이'); heightHandle.tabIndex = 0;
  heightHandle.title = '드래그하거나 방향키로 높이 조절 · 두 번 눌러 자동 높이로 복원'; panel.appendChild(heightHandle);
  const branches = new Map<Target, Branch>();
  const scenes = new Map(vm.scenes.map(scene => [scene.id, scene.name]));
  let focused: Target | null = null;
  let lastScene: string | null = null;
  const entities = new WeakMap<HTMLButtonElement, Entity>();
  let selected: Entity | null = null;
  let hovered: Entity | null = null;
  let timer = 0;
  let visible = true;
  let disposed = false;
  let hostAt = -Infinity;
  let active = false;
  let picking = false;
  let pickPress: number | null = null;
  let suppressClick = false;
  let position: { left: number; top: number } | null = null;
  let drag: { id: number; x: number; y: number; left: number; top: number; moved: boolean } | null = null;
  let heightDrag: { id: number; y: number; height: number } | null = null;

  const dock = document.createElement('button'); dock.type = 'button'; dock.textContent = '↩';
  dock.title = '원래 위치로'; dock.setAttribute('aria-label', dock.title);
  dock.onclick = () => { position = null; hostAt = -Infinity; syncHost(); };
  const close = document.createElement('button'); close.type = 'button'; close.textContent = '×';
  close.title = '패널 닫기'; close.setAttribute('aria-label', close.title);
  close.onclick = () => { panel.hidden = true; activity(); };
  title.append(dock, close);

  const text = (node: HTMLElement, value: string) => {
    if (node.textContent !== value) node.textContent = value;
  };
  const valid = (entity: Entity | null) => entity && !entity.removed && entity.target.sceneId === vm.currentSceneId
    && (entity.isClone ? entity.target.clones.includes(entity) : vm.targets.includes(entity.target)) ? entity : null;
  const entityButton = () => {
    const node = document.createElement('button'); node.type = 'button'; node.className = 'ti-entity';
    node.onclick = () => { selected = valid(entities.get(node) ?? null); update(); };
    return node;
  };
  const bind = (node: HTMLButtonElement, entity: Entity, label: string) => {
    entities.set(node, entity);
    text(node, label);
    node.title = `${entity.target.name} · ${entity.id}`;
    const pressed = String(entity === selected);
    if (node.getAttribute('aria-pressed') !== pressed) node.setAttribute('aria-pressed', pressed);
  };
  const drawClones = (branch: Branch) => {
    const clones = branch.target.clones;
    const total = clones.length;
    branch.space.style.height = `${total * ROW}px`;
    const top = tree.getBoundingClientRect().top - branch.space.getBoundingClientRect().top;
    const bottom = top + (tree.clientHeight || 224);
    const first = Math.min(total, Math.max(0, Math.floor(top / ROW) - 2));
    const end = Math.min(total, Math.max(first, Math.ceil(bottom / ROW) + 2));
    const count = end - first;
    while (branch.rows.length > count) branch.rows.pop()!.remove();
    while (branch.rows.length < count) {
      const row = entityButton(); branch.rows.push(row); branch.space.appendChild(row);
    }
    branch.rows.forEach((row, index) => {
      const at = first + index;
      const clone = clones[at];
      if (document.activeElement === row && entities.get(row) !== clone) row.blur();
      bind(row, clone, `클론 ${at + 1}${clone.visible ? '' : ' · 숨김'}`);
      row.style.top = `${at * ROW}px`;
    });
  };
  function syncScene() {
    if (lastScene === vm.currentSceneId) return;
    lastScene = vm.currentSceneId;
    branches.clear();
    focused = null;
    tree.replaceChildren();
    tree.scrollTop = 0;
    let initial = 0;
    for (const target of vm.targets) {
      if (target.sceneId !== lastScene) continue;
      const root = document.createElement('details'); root.className = 'ti-target';
      const head = document.createElement('summary');
      const label = entityButton(); head.appendChild(label); root.appendChild(head);
      head.addEventListener('click', event => { if (!target.clones.length) event.preventDefault(); });
      label.addEventListener('click', event => event.preventDefault());
      label.addEventListener('dblclick', () => { if (target.clones.length) setFocus(target); });
      const clones = document.createElement('div'); clones.className = 'ti-clones';
      const space = document.createElement('div'); space.className = 'ti-clone-space';
      clones.appendChild(space); root.appendChild(clones); tree.appendChild(root);
      branches.set(target, { target, root, label, space, rows: [] });
      if (target.clones.length && initial++ < 3) root.open = true;
      root.addEventListener('toggle', () => { if (active) update(); });
    }
  }
  const drawVisibleClones = () => {
    if (!active) return;
    for (const branch of branches.values()) {
      if (branch.root.open && !branch.root.hidden) drawClones(branch);
    }
  };
  tree.addEventListener('scroll', drawVisibleClones, { passive: true });
  const treeResize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(drawVisibleClones);
  treeResize?.observe(tree);

  const highlight = () => {
    renderer.setInspection(active ? valid(hovered) ?? valid(selected) : null, showBounds);
    if (vm.state !== 'run') renderer.flush();
  };
  const entityAt = (target: EventTarget | null) => {
    const node = target instanceof Element ? target.closest<HTMLButtonElement>('.ti-entity') : null;
    return node ? entities.get(node) ?? null : null;
  };
  tree.addEventListener('pointerover', event => { hovered = entityAt(event.target); if (active) highlight(); });
  tree.addEventListener('pointerleave', () => { hovered = null; if (active) highlight(); });
  tree.addEventListener('focusin', event => { hovered = entityAt(event.target); if (active) highlight(); });
  tree.addEventListener('focusout', () => { hovered = null; if (active) highlight(); });
  tree.addEventListener('keydown', event => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const entity = entityAt(event.target);
    if (!entity?.isClone) return;
    const index = entity.target.clones.indexOf(entity);
    const next = entity.target.clones[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (!next || index < 0) return;
    event.preventDefault(); reveal(next);
  });

  function setPicking(on: boolean) {
    picking = on;
    player.classList.toggle('ti-picking', on);
    pickButton.setAttribute('aria-pressed', String(on));
    hovered = null;
    hint.hidden = !on;
    highlight();
  }

  function reveal(entity: Entity) {
    syncScene();
    const branch = branches.get(entity.target);
    if (!branch) return;
    if (focused !== entity.target) focused = null;
    selected = entity;
    if (entity.isClone) {
      branch.root.open = true;
    }
    update();
    if (entity.isClone) {
      const index = entity.target.clones.indexOf(entity);
      if (index < 0) return;
      const top = branch.space.getBoundingClientRect().top - tree.getBoundingClientRect().top + index * ROW;
      if (top < 0 || top + ROW > tree.clientHeight) tree.scrollTop += top;
      drawClones(branch);
    }
    const row = entity.isClone ? branch.rows.find(row => entities.get(row) === entity) : branch.label;
    row?.scrollIntoView?.({ block: 'nearest' });
    row?.focus({ preventScroll: true });
  }

  const pick = (event: PointerEvent) => {
    const down = event.type === 'pointerdown';
    if (down) suppressClick = false;
    if (!picking || !(event.target instanceof Element) || !event.target.closest('.entropy-stage canvas, .entropy-cover')) return;
    if (down && event.button !== 0) return;
    const rect = renderer.canvasRect();
    if (!rect.width || !rect.height || event.clientX < rect.left || event.clientY < rect.top ||
        event.clientX >= rect.left + rect.width || event.clientY >= rect.top + rect.height) return;
    const entity = vm.entityAtPoint(
      (event.clientX - rect.left) / rect.width * live.stage.worldWidth,
      (event.clientY - rect.top) / rect.height * live.stage.worldHeight,
    );
    event.preventDefault(); event.stopImmediatePropagation();
    if (down) {
      pickPress = event.pointerId;
      suppressClick = true;
      if (entity) { setPicking(false); reveal(entity); return; }
    }
    hovered = entity; highlight();
  };
  const releasePick = (event: PointerEvent) => {
    if (pickPress === null || pickPress !== event.pointerId) return;
    pickPress = null; event.preventDefault(); event.stopImmediatePropagation();
    if (event.type === 'pointercancel') suppressClick = false;
  };
  // A canceled pointer press can still produce a click on the start button.
  const swallowClick = (event: MouseEvent) => {
    if (!suppressClick || event.detail === 0) return;
    suppressClick = false;
    event.preventDefault(); event.stopImmediatePropagation();
  };
  const cancelPick = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || (!picking && !menu.open)) return;
    if (menu.open) { menu.open = false; menuLabel.focus(); }
    else setPicking(false);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  player.addEventListener('pointermove', pick, true);
  player.addEventListener('pointerdown', pick, true);
  player.addEventListener('click', swallowClick, true);
  window.addEventListener('pointerup', releasePick, true);
  window.addEventListener('pointercancel', releasePick, true);
  document.addEventListener('keydown', cancelPick, true);

  function place(left: number, top: number) {
    const local = panel.parentElement === player;
    const rect = local ? player.getBoundingClientRect() : { width: window.innerWidth, height: window.innerHeight };
    position = {
      left: Math.max(8, Math.min(left, rect.width - panel.offsetWidth - 8)),
      top: Math.max(8, Math.min(top, rect.height - (title.offsetHeight || 38) - 8)),
    };
    panel.style.left = `${position.left}px`; panel.style.top = `${position.top}px`; panel.style.right = 'auto';
  }
  const dragMove = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      position = { left: drag.left, top: drag.top };
      hostAt = -Infinity; syncHost();
    }
    place(drag.left + dx, drag.top + dy);
    event.preventDefault();
  };
  const endDrag = () => {
    drag = null;
    document.removeEventListener('pointermove', dragMove, true);
    document.removeEventListener('pointerup', endDrag, true);
    document.removeEventListener('pointercancel', endDrag, true);
  };
  const blur = () => { endDrag(); endHeight(); pickPress = null; suppressClick = false; setPicking(false); };
  window.addEventListener('blur', blur);
  title.addEventListener('pointerdown', event => {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    setPicking(false);
    const rect = panel.getBoundingClientRect();
    const host = document.fullscreenElement?.contains(player) ? player.getBoundingClientRect() : { left: 0, top: 0 };
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY,
      left: rect.left - host.left, top: rect.top - host.top, moved: false };
    document.addEventListener('pointermove', dragMove, true);
    document.addEventListener('pointerup', endDrag, true);
    document.addEventListener('pointercancel', endDrag, true);
    event.preventDefault();
  });

  const heightMove = (event: PointerEvent) => {
    if (!heightDrag || event.pointerId !== heightDrag.id) return;
    const local = panel.parentElement === player;
    const available = local ? player.getBoundingClientRect().height : window.innerHeight;
    const height = Math.max(220, Math.min(available - 16, heightDrag.height + event.clientY - heightDrag.y));
    panel.style.height = `${height}px`;
    if (position) place(position.left, position.top);
    event.preventDefault();
  };
  const endHeight = () => {
    heightDrag = null;
    document.removeEventListener('pointermove', heightMove, true);
    document.removeEventListener('pointerup', endHeight, true);
    document.removeEventListener('pointercancel', endHeight, true);
  };
  heightHandle.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    endDrag();
    heightDrag = { id: event.pointerId, y: event.clientY, height: panel.getBoundingClientRect().height };
    document.addEventListener('pointermove', heightMove, true);
    document.addEventListener('pointerup', endHeight, true);
    document.addEventListener('pointercancel', endHeight, true);
    event.preventDefault();
  });
  heightHandle.addEventListener('dblclick', () => { panel.style.height = ''; });
  heightHandle.addEventListener('keydown', event => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    const local = panel.parentElement === player;
    const available = local ? player.getBoundingClientRect().height : window.innerHeight;
    const height = panel.getBoundingClientRect().height + (event.key === 'ArrowDown' ? 20 : -20);
    panel.style.height = `${Math.max(220, Math.min(available - 16, height))}px`;
    if (position) place(position.left, position.top);
    event.preventDefault();
  });

  function setFocus(target: Target | null) {
    syncScene();
    if (target && !branches.has(target)) return;
    focused = target;
    if (target) branches.get(target)!.root.open = true;
    tree.scrollTop = 0;
    update();
    if (selected && (!target || selected.isClone)) reveal(selected);
    else if (target) sceneBack.focus();
  }

  function update() {
    if (!active) return;
    syncScene();
    selected = valid(selected); hovered = valid(hovered);
    const sceneName = scenes.get(vm.currentSceneId) ?? '';
    sceneBack.hidden = !focused;
    text(pathName, focused ? `${sceneName} › ${focused.name}` : sceneName);
    focusButton.hidden = !!focused || !selected?.target.clones.length;
    let cloneCount = 0;
    for (const branch of branches.values()) {
      const target = branch.target;
      const count = target.clones.length;
      cloneCount += count;
      branch.root.hidden = !!focused && target !== focused;
      if (!branch.root.hidden) {
        branch.root.classList.toggle('ti-no-clones', !count);
        if (!count && branch.root.open) branch.root.open = false;
        bind(branch.label, target.entity, `${target.name}${count ? ` · 클론 ${count}` : ''}${target.entity.visible ? '' : ' · 숨김'}`);
      }
      if (!branch.root.hidden && branch.root.open) drawClones(branch);
      else if (branch.rows.length) {
        branch.rows.forEach(row => row.remove()); branch.rows.length = 0;
      }
    }
    const state = vm.state === 'run' ? '실행 중' : vm.state === 'pause' ? '일시정지' : '정지';
    text(status, `${state} · 오브젝트 ${branches.size}${cloneCount ? ` · 클론 ${cloneCount}` : ''}`);
    const entity = selected;
    info.hidden = !entity;
    if (entity) {
      const threads = entity.target.threads.filter(thread => thread.entity === entity && !thread.done);
      const n = (value: number) => Number.isFinite(value) ? String(Math.round(value * 100) / 100) : String(value);
      text(infoName, `${entity.target.name}${entity.isClone ? ' (클론)' : ''}`);
      const data = [
        `X ${n(entity.x)} · Y ${n(entity.y)}`, `${n(entity.rotation)}°`, `${n(entity.width)} × ${n(entity.height)}`,
        `${n(entity.scaleX)} × ${n(entity.scaleY)}`, entity.visible ? '보임' : '숨김', n(entity.effect.alpha),
        entity.picture?.name ?? '없음', `${threads.length}${threads.slice(0, 10).map(thread => `\n${thread.script.event} · 깊이 ${thread.depth}`).join('')}`, entity.id,
      ];
      values.forEach((value, index) => text(value, data[index]!));
    }
    highlight();
  }

  function activity() {
    const next = !panel.hidden && visible && !document.hidden && panel.isConnected;
    if (next === active) return;
    active = next;
    window.clearInterval(timer); timer = 0;
    if (active) { update(); timer = window.setInterval(update, 500); }
    else { menu.open = false; endDrag(); endHeight(); setPicking(false); }
  }
  document.addEventListener('visibilitychange', activity);
  const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(entries => {
    visible = entries[0]?.isIntersecting ?? false; activity();
  });
  observer?.observe(panel);

  function syncHost() {
    if (disposed || !player.isConnected) return;
    const now = performance.now();
    if (now - hostAt < 1000) return;
    hostAt = now;
    const fullscreen = document.fullscreenElement;
    const host = fullscreen?.contains(player) ? player : position ? document.body : options.dock?.() ?? document.body;
    if (panel.parentElement !== host) host.prepend(panel);
    dock.hidden = !position;
    panel.classList.toggle('ti-floating', host === player || host === document.body);
    panel.classList.toggle('ti-detached', host === document.body);
    if (position && !panel.hidden) place(position.left, position.top);
    else if (!position) { panel.style.left = ''; panel.style.top = ''; panel.style.right = ''; }
    activity();
  }
  const fullscreen = () => { hostAt = -Infinity; syncHost(); };
  document.addEventListener('fullscreenchange', fullscreen);
  const resize = () => { if (position && !panel.hidden) place(position.left, position.top); };
  window.addEventListener('resize', resize);
  syncHost();
  return {
    syncHost,
    get enabled() { return !panel.hidden; },
    open() { panel.hidden = false; hostAt = -Infinity; syncHost(); panel.scrollIntoView?.({ block: 'nearest' }); activity(); },
    toggle() {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) { hostAt = -Infinity; syncHost(); }
      activity();
    },
    dispose() {
      if (disposed) return;
      disposed = true; active = false; window.clearInterval(timer);
      endDrag(); endHeight(); setPicking(false);
      observer?.disconnect();
      treeResize?.disconnect();
      document.removeEventListener('visibilitychange', activity);
      document.removeEventListener('fullscreenchange', fullscreen);
      window.removeEventListener('resize', resize);
      window.removeEventListener('blur', blur);
      player.removeEventListener('pointermove', pick, true);
      player.removeEventListener('pointerdown', pick, true);
      player.removeEventListener('click', swallowClick, true);
      window.removeEventListener('pointerup', releasePick, true);
      window.removeEventListener('pointercancel', releasePick, true);
      document.removeEventListener('keydown', cancelPick, true);
      renderer.setInspection(null);
      if (vm.state !== 'run') renderer.flush();
      panel.remove();
    },
  };
}
