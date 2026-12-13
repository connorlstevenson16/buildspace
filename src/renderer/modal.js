// One reusable in-app confirm card (replaces native dialogs so everything matches the app's look).
//
// showModal({
//   icon: '■', color: '#f87171', title, body: Node | string | (Node|string)[],
//   typeToConfirm: 'exact text' (optional: the danger button stays disabled until it's typed),
//   actions: [{ label, kind: 'btn'|'primary-sm'|'danger'|'warn', value, run?: async () => ({ ok, error }) }],
// }) → Promise<value | null>        (null = dismissed)
//
// An action with `run` keeps the card open with a busy label until it succeeds; errors show inline.

const $ = (id) => document.getElementById(id);

export function showModal({ icon = '?', color, title, body, typeToConfirm, typeLabel, actions, wide = false, onReady }) {
  return new Promise((resolve) => {
    const backdrop = $('modal');
    backdrop.querySelector('.modal').classList.toggle('wide', wide);
    $('modal-icon').textContent = icon;
    $('modal-icon').style.setProperty('--c', color ?? 'var(--accent)');
    $('modal-title').textContent = title;
    const bodyEl = $('modal-body');
    bodyEl.replaceChildren(...[body].flat().filter(Boolean).map((b) => (b instanceof Node ? b : para(b))));
    $('modal-error').hidden = true;

    const input = $('modal-input');
    $('modal-type').hidden = !typeToConfirm;
    input.value = '';
    $('modal-type-label').textContent = typeLabel ?? `Type “${typeToConfirm}” to confirm`;

    let busy = false;
    const buttons = actions.map((a) => {
      const b = document.createElement('button');
      b.className = `btn ${a.kind ?? ''}`.trim();
      b.textContent = a.label;
      b.addEventListener('click', async () => {
        if (busy) return;
        if (!a.run) return finish(a.value ?? null);
        busy = true;
        buttons.forEach((x) => (x.disabled = true));
        const original = b.textContent;
        b.textContent = a.busyLabel ?? 'Working…';
        let res;
        try {
          res = await a.run(input.value.trim());
        } catch (err) {
          res = { ok: false, error: String(err?.message ?? err) };
        }
        busy = false;
        b.textContent = original;
        buttons.forEach((x) => (x.disabled = false));
        syncTyped();
        if (res?.ok === false) {
          $('modal-error').hidden = false;
          $('modal-error').textContent = res.error ?? 'Something went wrong.';
        } else {
          finish(a.value ?? res ?? true);
        }
      });
      if (a.needsTyped) b.dataset.needsTyped = '1';
      return b;
    });
    $('modal-actions').replaceChildren(...buttons);

    function syncTyped() {
      const okTyped = !typeToConfirm || input.value.trim() === typeToConfirm;
      for (const b of buttons) if (b.dataset.needsTyped) b.disabled = !okTyped || busy;
    }
    input.oninput = syncTyped;
    syncTyped();

    function onKey(e) {
      if (e.key === 'Escape' && !busy) {
        e.stopPropagation();
        finish(null);
      }
    }
    function onBackdrop(e) {
      if (e.target === backdrop && !busy) finish(null);
    }
    function finish(value) {
      backdrop.hidden = true;
      removeEventListener('keydown', onKey, true);
      backdrop.removeEventListener('mousedown', onBackdrop);
      resolve(value);
    }
    addEventListener('keydown', onKey, true);
    backdrop.addEventListener('mousedown', onBackdrop);
    backdrop.hidden = false;
    // Never start focus on a destructive button: a stray Enter must be harmless.
    const safe = buttons.find((b, i) => actions[i].initialFocus && actions[i].kind !== 'danger')
      ?? buttons.filter((b, i) => actions[i].kind !== 'danger').at(-1);
    (typeToConfirm ? input : safe ?? buttons[0])?.focus();
    onReady?.(finish);
  });
}

function para(text) {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
}
