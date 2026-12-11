/* Device Theme: applies and remembers this device's theme (see docs/themes.md, ADR-0006).
   The Board does not use this; it follows the Board Theme set by the teacher (board.js). */
(function () {
  var THEMES = [
    { id: 'classic', label: 'Classic' },
    { id: 'hc', label: 'High-Contrast Light' },
    { id: 'dark', label: 'Dark' },
    { id: 'calm', label: 'Calm (low-glare)' },
    { id: 'brand', label: 'College Brand' },
  ];
  var KEY = 'starter_device_theme';
  function valid(id) { return THEMES.some(function (t) { return t.id === id; }); }
  function get() {
    try { var v = localStorage.getItem(KEY); if (valid(v)) return v; } catch (e) {}
    return 'classic';
  }
  function apply(id) { document.documentElement.setAttribute('data-theme', valid(id) ? id : 'classic'); }
  function set(id) {
    if (!valid(id)) id = 'classic';
    try { localStorage.setItem(KEY, id); } catch (e) {}
    apply(id);
  }
  function mount(el) {
    if (!el || el.dataset.themeMounted) return;
    el.dataset.themeMounted = '1';
    var label = document.createElement('label');
    label.className = 'theme-picker';
    label.appendChild(document.createTextNode('Theme '));
    var sel = document.createElement('select');
    sel.setAttribute('aria-label', 'Theme for this device');
    THEMES.forEach(function (t) {
      var o = document.createElement('option');
      o.value = t.id; o.textContent = t.label;
      sel.appendChild(o);
    });
    sel.value = get();
    sel.addEventListener('change', function () { set(sel.value); });
    label.appendChild(sel);
    el.appendChild(label);
  }
  function mountAll() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-theme-picker]'), mount);
  }
  apply(get());
  window.addEventListener('storage', function (e) { if (e.key === KEY) apply(get()); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll); else mountAll();
  window.StarterTheme = { themes: THEMES, get: get, set: set, mount: mount };
})();
