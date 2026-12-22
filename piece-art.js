// 3D-looking pieces drawn as SVG: chess pieces, janggi pieces and yut sticks.
// Shared gradients live once in a hidden <svg> so every piece can use them.

const DEFS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="cpW" x1="0" x2="1">
      <stop offset="0" stop-color="#9db9d7"/><stop offset=".29" stop-color="#faffff"/>
      <stop offset=".57" stop-color="#e7f4ff"/><stop offset="1" stop-color="#7f9ebe"/>
    </linearGradient>
    <linearGradient id="cpB" x1="0" x2="1">
      <stop offset="0" stop-color="#1d2857"/><stop offset=".31" stop-color="#5266a4"/>
      <stop offset=".57" stop-color="#313d76"/><stop offset="1" stop-color="#131d42"/>
    </linearGradient>
    <linearGradient id="cpShine" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset=".6" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
    <radialGradient id="jgCho" cx=".38" cy=".3" r=".8">
      <stop offset="0" stop-color="#faffef"/><stop offset=".55" stop-color="#e5f6dc"/><stop offset="1" stop-color="#b5d2ac"/>
    </radialGradient>
    <radialGradient id="jgHan" cx=".38" cy=".3" r=".8">
      <stop offset="0" stop-color="#fffdf0"/><stop offset=".55" stop-color="#ffebe2"/><stop offset="1" stop-color="#e6b9b1"/>
    </radialGradient>
    <linearGradient id="jgSide" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#85977b"/><stop offset="1" stop-color="#536851"/>
    </linearGradient>
  </defs>
</svg>`;

export function ensureArtDefs() {
  if (document.getElementById('cpW')) return;
  const holder = document.createElement('div');
  holder.innerHTML = DEFS.trim();
  document.body.prepend(holder.firstChild);
}

// Staunton-style outlines in a 45x45 box (drawn for this app)
const BASE = 'M10 41h25a1.6 1.6 0 0 0 1.6-1.6v-1.6a2.2 2.2 0 0 0-2.2-2.2H10.6a2.2 2.2 0 0 0-2.2 2.2v1.6A1.6 1.6 0 0 0 10 41z';
const SHAPES = {
  P: [
    'M13.5 35.6h18l-1.6-3.2h-14.8z',
    'M19 20.5c0 5-2.6 8.8-4.6 11.9h16.2c-2-3.1-4.6-6.9-4.6-11.9z',
    'M17.6 18.2h9.8l-.9 2.3h-8z',
    'M22.5 6.8a5.6 5.6 0 1 0 0 11.2 5.6 5.6 0 1 0 0-11.2z',
  ],
  R: [
    'M12.5 35.6h20l-1.4-3.2H13.9z',
    'M14.6 32.4l1.6-12.6h12.6l1.6 12.6z',
    'M14 19.8h17l-1.4-2.4H15.4z',
    'M12.6 17.4V9.6h4.3v3h3.3v-3h4.6v3h3.3v-3h4.3v7.8z',
  ],
  N: [
    'M12.5 35.6h20l-1.4-3.2H13.9z',
    'M14.2 32.4c-.6-5.8 2.4-9.6 6.6-12.6-2.6-.2-4.7.9-6.3 2.6-1.8-.5-3-2.2-2.4-4 1.4-3.6 5.6-7.6 8.4-9.6l-.4-3.4 2.8 2.4c7 .3 11.6 5.6 11.6 14.4 0 4.6-.9 8-1.9 10.2z',
  ],
  B: [
    'M12.5 35.6h20l-1.4-3.2H13.9z',
    'M18 27.2c0 2.4-1.6 3.8-3.6 5.2h16.2c-2-1.4-3.6-2.8-3.6-5.2z',
    'M16.8 24.6h11.4l-.9 2.6h-9.6z',
    'M22.5 9.8c-5.2 3-7.8 7-7.8 10.4 0 2.8 2.8 4.4 7.8 4.4s7.8-1.6 7.8-4.4c0-3.4-2.6-7.4-7.8-10.4z',
    'M22.5 5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z',
  ],
  Q: [
    'M12.5 35.6h20l-1.4-3.2H13.9z',
    'M16 29.8c0 1.2-.9 2.1-2 2.6h17c-1.1-.5-2-1.4-2-2.6z',
    'M14.8 27.2h15.4l-.9 2.6H15.7z',
    'M11.6 13.6l3.2 13.6h15.4l3.2-13.6-5.6 7.2-1.9-9-3.4 8.4-3.4-8.4-1.9 9z',
    'M11.6 9.6a2 2 0 1 0 0 4 2 2 0 1 0 0-4zm5.7-1.4a2 2 0 1 0 0 4 2 2 0 1 0 0-4zm5.2-.9a2 2 0 1 0 0 4 2 2 0 1 0 0-4zm5.2.9a2 2 0 1 0 0 4 2 2 0 1 0 0-4zm5.7 1.4a2 2 0 1 0 0 4 2 2 0 1 0 0-4z',
  ],
  K: [
    'M12.5 35.6h20l-1.4-3.2H13.9z',
    'M16.2 30c0 1-.8 1.9-2 2.4h16.6c-1.2-.5-2-1.4-2-2.4z',
    'M15.2 27.4h14.6l-.9 2.6H16.1z',
    'M22.5 11.2c-3 0-4.2 2.4-4.2 4-4-2-8.4-.2-8.4 4 0 4 4.1 6.6 5.3 8.2h14.6c1.2-1.6 5.3-4.2 5.3-8.2 0-4.2-4.4-6-8.4-4 0-1.6-1.2-4-4.2-4z',
    'M21.2 2.6h2.6v2.6h2.6v2.6h-2.6v3.4h-2.6V7.8h-2.6V5.2h2.6z',
  ],
};

const svgCache = new Map();
export function chessPieceSVG(side, kind) {
  const key = side + kind;
  if (svgCache.has(key)) return svgCache.get(key);
  const fill = side === 'w' ? 'url(#cpW)' : 'url(#cpB)';
  const stroke = side === 'w' ? '#2b577e' : '#101833';
  const paths = [BASE, ...SHAPES[kind]]
    .map((d) => `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="1.1" stroke-linejoin="round"/>`)
    .join('');
  // soft top shine and details
  const shine = SHAPES[kind]
    .slice(-1)
    .map((d) => `<path d="${d}" fill="url(#cpShine)" opacity="${side === 'w' ? '.5' : '.35'}"/>`)
    .join('');
  const extra =
    kind === 'N'
      ? `<circle cx="21.4" cy="13.6" r="1.3" fill="${side === 'w' ? '#23456a' : '#d7e5ff'}"/><path d="M27 11.5c2.4 2 3.6 5 3.6 9" fill="none" stroke="${side === 'w' ? '#89a7c7' : '#7385b6'}" stroke-width="1"/>`
      : kind === 'B'
      ? `<path d="M24.6 14.2l-4.2 5.2" stroke="${stroke}" stroke-width="1.2" stroke-linecap="round"/>`
      : '';
  const svg = `<svg class="chess-svg" viewBox="0 0 45 45" aria-hidden="true">${paths}${shine}${extra}</svg>`;
  svgCache.set(key, svg);
  return svg;
}

// Octagonal janggi piece with thickness and an engraved letter
const OCT = (inset, dy = 0) => {
  const a = 4 + inset;
  const b = 29 + inset * 0.4;
  const c = 71 - inset * 0.4;
  const d = 96 - inset;
  const e = 88 - inset;
  return [
    [b, a], [c, a], [d, b - 4], [d, e - 25], [c, e], [b, e], [a, e - 25], [a, b - 4],
  ]
    .map(([x, y]) => `${x},${y + dy}`)
    .join(' ');
};
export function janggiPieceSVG(side, label) {
  const cho = side === 'c';
  const color = cho ? '#176044' : '#a92d45';
  const face = cho ? 'jgCho' : 'jgHan';
  return `<svg class="janggi-svg" viewBox="0 0 100 100" aria-hidden="true">
    <polygon points="${OCT(0, 8)}" fill="url(#jgSide)"/>
    <polygon points="${OCT(0)}" fill="url(#${face})" stroke="${color}" stroke-width="2"/>
    <polygon points="${OCT(9)}" fill="none" stroke="${color}" stroke-width="3.2"/>
    <text x="50" y="${label.length > 1 ? 58 : 60}" text-anchor="middle" font-size="${label.length > 1 ? 34 : 44}" font-weight="900" fill="#fff" opacity=".8" dy="1.6">${label}</text>
    <text x="50" y="${label.length > 1 ? 58 : 60}" text-anchor="middle" font-size="${label.length > 1 ? 34 : 44}" font-weight="900" fill="${color}">${label}</text>
  </svg>`;
}

// One yut stick: flat side (배, with marks) and round back (등)
export function yutStickHTML(marked) {
  // X patterns are carved on the round back; only the 빽도 stick has a mark on its flat side
  const back = '<b class="mk"></b><b class="mk"></b><b class="mk"></b>';
  const front = marked ? '<b class="mk red"></b>' : '';
  return `<span class="yut-stick${marked ? ' marked' : ''}"><span class="face flat">${front}</span><span class="face round">${back}</span></span>`;
}
