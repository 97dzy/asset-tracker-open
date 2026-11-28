'use strict';

// All geometry uses Electron's device-independent coordinates (including negative monitors).
function snapBounds(bounds, area, threshold = 24, preferredEdge = null) {
  const b = { ...bounds, width: Math.min(bounds.width, area.width), height: Math.min(bounds.height, area.height) };
  const distances = {
    left: Math.abs(b.x - area.x), right: Math.abs(b.x + b.width - area.x - area.width),
    top: Math.abs(b.y - area.y), bottom: Math.abs(b.y + b.height - area.y - area.height),
  };
  const edge = preferredEdge || Object.keys(distances).sort((a, z) => distances[a] - distances[z])[0];
  b.x = Math.max(area.x, Math.min(b.x, area.x + area.width - b.width));
  b.y = Math.max(area.y, Math.min(b.y, area.y + area.height - b.height));
  if (!preferredEdge && distances[edge] > threshold) return { bounds: b, edge: null };
  if (edge === 'left') b.x = area.x;
  if (edge === 'right') b.x = area.x + area.width - b.width;
  if (edge === 'top') b.y = area.y;
  if (edge === 'bottom') b.y = area.y + area.height - b.height;
  return { bounds: b, edge };
}
function hiddenBounds(bounds, area, edge, strip = 8) {
  const b = { ...bounds };
  if (edge === 'left') b.x = area.x - b.width + strip;
  if (edge === 'right') b.x = area.x + area.width - strip;
  if (edge === 'top') b.y = area.y - b.height + strip;
  if (edge === 'bottom') b.y = area.y + area.height - strip;
  return b;
}
function contains(bounds, point) {
  return point.x >= bounds.x && point.x < bounds.x + bounds.width && point.y >= bounds.y && point.y < bounds.y + bounds.height;
}

function attachEdgeDock(win, screen, state, saveState, { now = Date.now, interval = setInterval, clear = clearInterval } = {}) {
  let visible = win.getBounds();
  let edge = null, resizeEdge = null, hidden = false, dragging = false, applying = false, lastInside = now();
  const options = { enabled: state.miniEdgeSnap !== false, autoHide: state.miniEdgeAutoHide === true };
  const status = () => ({ ...options, edge, hidden });
  const notify = () => {
    if (!win.isDestroyed()) win.webContents.send('mini:dock-state', status());
  };
  function apply(bounds) {
    const current = win.getBounds();
    if (Object.keys(bounds).every(k => bounds[k] === current[k])) return;
    applying = true;
    try { win.setBounds(bounds); } finally { applying = false; }
  }
  function remember() {
    state.mini = { ...visible };
    state.miniDockEdge = edge;
    saveState();
  }
  function reveal() {
    if (hidden) { hidden = false; apply(visible); notify(); }
    lastInside = now();
  }
  function snap(preferred = null) {
    if (applying || hidden || dragging || win.isDestroyed()) return;
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    const result = snapBounds(win.getBounds(), area, options.enabled ? 24 : -1, options.enabled ? preferred : null);
    visible = result.bounds; edge = result.edge;
    apply(visible); remember(); lastInside = now(); notify();
  }
  function tick() {
    if (win.isDestroyed() || !win.isVisible() || win.isMinimized() || dragging) return;
    const point = screen.getCursorScreenPoint();
    const area = screen.getDisplayMatching(visible).workArea;
    // Clip the hit area to the monitor: an adjoining monitor must not reveal an off-screen body.
    const raw = win.getBounds();
    const hit = { x: Math.max(raw.x, area.x), y: Math.max(raw.y, area.y) };
    hit.width = Math.max(0, Math.min(raw.x + raw.width, area.x + area.width) - hit.x);
    hit.height = Math.max(0, Math.min(raw.y + raw.height, area.y + area.height) - hit.y);
    if (contains(hit, point)) { reveal(); return; }
    if (options.enabled && options.autoHide && edge && !hidden && now() - lastInside >= 900) {
      hidden = true; apply(hiddenBounds(visible, area, edge)); notify();
    }
  }
  win.on('will-move', () => { reveal(); dragging = true; edge = null; });
  win.on('moved', () => { if (!applying && !hidden) { dragging = false; snap(); } });
  win.on('will-resize', () => { reveal(); resizeEdge = edge; dragging = true; });
  win.on('resized', () => { if (!applying && !hidden) { dragging = false; snap(resizeEdge); resizeEdge = null; } });
  win.on('show', reveal);
  const displayChanged = () => { reveal(); dragging = false; snap(edge); };
  screen.on('display-removed', displayChanged);
  screen.on('display-metrics-changed', displayChanged);
  const timer = interval(tick, 180);
  timer?.unref?.();
  win.once('closed', () => {
    clear(timer);
    screen.removeListener('display-removed', displayChanged);
    screen.removeListener('display-metrics-changed', displayChanged);
  });
  snap(state.miniDockEdge || null);
  return {
    status, reveal, snap, tick,
    visibleBounds: () => hidden || applying ? { ...visible } : win.getBounds(),
    setOptions(value) {
      reveal();
      if (typeof value.enabled === 'boolean') options.enabled = value.enabled;
      if (typeof value.autoHide === 'boolean') options.autoHide = value.autoHide;
      state.miniEdgeSnap = options.enabled; state.miniEdgeAutoHide = options.autoHide;
      snap(); saveState(); return status();
    },
  };
}
module.exports = { snapBounds, hiddenBounds, contains, attachEdgeDock };
