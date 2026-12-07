import { resolveCondensedPianoKeyStates } from '../instruments/piano.mjs';
import { midiToSaxNoteName } from '../instruments/saxophone.mjs';
import {
  BaseHighwayRenderer,
  computeLaneGeometries,
  drawCenterPill,
  drawConcertinaHeaderHud,
  drawHeaderBar,
  drawIntonationGauge,
  drawPianoManualHeaderHud,
  drawShapeSymbol,
  getStagePalette,
  roundRectPath,
} from './baseHighwayRenderer.mjs';
import {
  computeNormalizedLaneSpans,
  createDeckLayout,
  pointInQuad,
  projectDeckPoint,
  unprojectScreenToDeck,
} from './perspective3d.mjs';

const VERTEX_SHADER_SRC = `
  attribute vec2 a_pos;
  attribute vec4 a_color;
  uniform vec2 u_resolution;
  varying vec4 v_color;
  void main() {
    vec2 zeroToOne = a_pos / u_resolution;
    vec2 clip = zeroToOne * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    v_color = a_color;
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision mediump float;
  varying vec4 v_color;
  void main() {
    gl_FragColor = v_color;
  }
`;

function hexToRgb(hex) {
  const clean = String(hex || '#38bdf8').replace('#', '');
  if (clean.length === 3) {
    return [
      Number.parseInt(clean[0] + clean[0], 16) / 255,
      Number.parseInt(clean[1] + clean[1], 16) / 255,
      Number.parseInt(clean[2] + clean[2], 16) / 255,
    ];
  }
  const num = Number.parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(num)) return [0.22, 0.74, 0.97];
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

function shadeRgb(rgb, factor, fog = 1, bgRgb = [0.04, 0.06, 0.11]) {
  const lit = [Math.min(1, rgb[0] * factor), Math.min(1, rgb[1] * factor), Math.min(1, rgb[2] * factor)];
  return [
    bgRgb[0] + (lit[0] - bgRgb[0]) * fog,
    bgRgb[1] + (lit[1] - bgRgb[1]) * fog,
    bgRgb[2] + (lit[2] - bgRgb[2]) * fog,
  ];
}

class MeshBatch {
  constructor(initialVertices = 16384) {
    this.floatsPerVertex = 6; // x, y, r, g, b, a
    this.data = new Float32Array(initialVertices * this.floatsPerVertex);
    this.vertexCount = 0;
  }

  reset() {
    this.vertexCount = 0;
  }

  _ensure(extraVertices) {
    const needed = (this.vertexCount + extraVertices) * this.floatsPerVertex;
    if (needed <= this.data.length) return;
    let nextLen = this.data.length * 2;
    while (nextLen < needed) nextLen *= 2;
    const grown = new Float32Array(nextLen);
    grown.set(this.data.subarray(0, this.vertexCount * this.floatsPerVertex));
    this.data = grown;
  }

  pushVertex(x, y, r, g, b, a = 1) {
    this._ensure(1);
    const idx = this.vertexCount * this.floatsPerVertex;
    this.data[idx] = x;
    this.data[idx + 1] = y;
    this.data[idx + 2] = r;
    this.data[idx + 3] = g;
    this.data[idx + 4] = b;
    this.data[idx + 5] = a;
    this.vertexCount += 1;
  }

  pushQuad(p0, p1, p2, p3, rgb, alpha = 1) {
    this._ensure(6);
    const [r, g, b] = rgb;
    this.pushVertex(p0.x, p0.y, r, g, b, alpha);
    this.pushVertex(p1.x, p1.y, r, g, b, alpha);
    this.pushVertex(p2.x, p2.y, r, g, b, alpha);

    this.pushVertex(p0.x, p0.y, r, g, b, alpha);
    this.pushVertex(p2.x, p2.y, r, g, b, alpha);
    this.pushVertex(p3.x, p3.y, r, g, b, alpha);
  }
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createProgram(gl) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
  if (!vs || !fs) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

/**
 * Desaturate an RGB color (`[r, g, b]` in `0..1`) toward a balanced neutral slate
 * so inactive Strings lanes/slots recede visually behind the active bowed string.
 */
export function desaturateRgb(rgb, saturation = 0.25, isDark = true) {
  const luma = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  const neutral = isDark ? Math.max(0.42, Math.min(0.62, luma * 0.82)) : Math.max(0.32, Math.min(0.54, luma * 0.72));
  const s = Math.max(0, Math.min(1, Number(saturation) || 0));
  return [neutral * (1 - s) + rgb[0] * s, neutral * (1 - s) + rgb[1] * s, neutral * (1 - s) + rgb[2] * s];
}

/**
 * Compute upright vertical rack metrics (in `heightPx` above the deck surface) for
 * both the bottom Strings gate at `z = 0` and camera-facing 3D note blocks.
 * Using `heightPx` causes vertical row spacing to scale with `scale^1`, avoiding
 * `scale^2` foreshortening squash down the highway.
 */
export function computeStringsRackMetrics(layout, stringCount = 4) {
  const safeCount = Math.max(1, Number(stringCount) || 4);
  const safeDepthSpan = Math.max(320, Number(layout?.depthSpan) || 440);
  const hurdleUnitPx = Math.max(155, Math.min(220, safeDepthSpan * 0.38));
  const hurdleHeightNorm = Number((safeCount * 0.11).toFixed(4));
  const hurdleHeightPx = hurdleHeightNorm * hurdleUnitPx;
  const rowPitchH = hurdleHeightPx / safeCount;
  const frameBottomH = 2.0;
  const baseCenterH = frameBottomH + rowPitchH * 0.52;
  const hForRow = (row) => baseCenterH + (safeCount - 1 - row) * rowPitchH;
  const frameTopH = frameBottomH + hurdleHeightPx + 2.0;
  const activeHalfH = rowPitchH * 0.31;
  const inactiveHalfH = Math.max(1.1, rowPitchH * 0.075);
  return {
    stringCount: safeCount,
    hurdleHeightNorm,
    hurdleHeightPx,
    rowPitchH,
    baseCenterH,
    hForRow,
    frameBottomH,
    frameTopH,
    activeHalfH,
    inactiveHalfH,
  };
}

export function computePianoManualRackMetrics(layout) {
  const safeDepthSpan = Math.max(320, Number(layout?.depthSpan) || 440);
  const hurdleUnitPx = Math.max(155, Math.min(220, safeDepthSpan * 0.38));
  const hurdleHeightNorm = 0.25;
  const hurdleHeightPx = hurdleHeightNorm * hurdleUnitPx;
  const rowPitchH = hurdleHeightPx / 2;
  const frameBottomH = 4.0;
  const baseCenterH = frameBottomH + rowPitchH * 0.52;
  const hForRowIndex = (rowIndex) => baseCenterH + rowIndex * rowPitchH;
  const frameTopH = frameBottomH + hurdleHeightPx + 2.0;
  const activeHalfH = rowPitchH * 0.3;
  const inactiveHalfH = Math.max(1.1, rowPitchH * 0.085);
  return {
    rowCount: 2,
    hurdleHeightNorm,
    hurdleHeightPx,
    rowPitchH,
    baseCenterH,
    hForRowIndex,
    frameBottomH,
    frameTopH,
    activeHalfH,
    inactiveHalfH,
  };
}

/**
 * Compute upright -0.25 rad tilted rack metrics (in `heightPx`) for Anglo Concertina
 * 2-row (`20_cg`: Inner, Home) and 3-row (`30_*`: Inner, Home, Outer) bottom-to-top stacks.
 */
export function computeConcertinaRackMetrics(layout, rowCount = 3) {
  const safeRows = Math.max(2, Math.min(3, Number(rowCount) || 3));
  const safeDepthSpan = Math.max(320, Number(layout?.depthSpan) || 440);
  const hurdleUnitPx = Math.max(145, Math.min(210, safeDepthSpan * 0.36));
  const hurdleHeightNorm = Number((safeRows * 0.12).toFixed(4));
  const hurdleHeightPx = hurdleHeightNorm * hurdleUnitPx;
  const rowPitchH = hurdleHeightPx / safeRows;
  const frameBottomH = 2.0;
  const baseCenterH = frameBottomH + rowPitchH * 0.52;
  const hForRowIndex = (rowIndex) => baseCenterH + rowIndex * rowPitchH;
  const frameTopH = frameBottomH + hurdleHeightPx + 2.0;
  const inactiveHalfH = Math.max(1.1, rowPitchH * 0.085);
  const activeHalfH = inactiveHalfH * 3.0;
  const zTiltForHeight = (h) => (h * 0.2553) / safeDepthSpan;
  return {
    rowCount: safeRows,
    hurdleHeightNorm,
    hurdleHeightPx,
    rowPitchH,
    baseCenterH,
    hForRowIndex,
    zTiltForHeight,
    frameBottomH,
    frameTopH,
    activeHalfH,
    inactiveHalfH,
  };
}

/**
 * WebGL2 / WebGL1 Guitar Hero-style 3D tilted highway renderer paired with a
 * crisp transparent 2D HUD canvas for badges, Strings shapes, headers, and gauges.
 * Implements the exact BaseHighwayRenderer interface so it is 100% replaceable
 * with Highway2DRenderer.
 */
export class Highway3DRenderer extends BaseHighwayRenderer {
  constructor(options = {}) {
    super(options);
    this.onFallbackNeeded = options.onFallbackNeeded ?? null;
    this.stageEl = null;
    this.glCanvas = null;
    this.hudCanvas = null;
    this.gl = null;
    this.hudCtx = null;
    this.program = null;
    this.buffer = null;
    this.posLoc = -1;
    this.colorLoc = -1;
    this.resLoc = null;
    this.batch = new MeshBatch();
    this.additiveBatch = new MeshBatch(4096);
    this.pianoHitQuads = [];
    this.lastLayout = null;
    this.lastLaneSpans = [];
    this._onContextLost = (e) => {
      e.preventDefault();
      this.onFallbackNeeded?.('WebGL context lost');
    };
  }

  get mode() {
    return '3d';
  }

  mount(containerEl) {
    super.mount(containerEl);
    if (!containerEl || typeof document === 'undefined') return this;

    const existing2D = containerEl.querySelector?.('#highway-canvas');
    if (existing2D) existing2D.hidden = true;

    if (!this.stageEl) {
      this.stageEl = document.createElement('div');
      this.stageEl.className = 'highway-3d-stage';

      this.glCanvas = document.createElement('canvas');
      this.glCanvas.className = 'highway-gl-canvas';
      this.glCanvas.setAttribute('aria-hidden', 'true');

      this.hudCanvas = document.createElement('canvas');
      this.hudCanvas.className = 'highway-hud-canvas';
      this.hudCanvas.setAttribute('aria-label', '3D scrolling instrument fingering highway');

      this.stageEl.append(this.glCanvas, this.hudCanvas);
      this.glCanvas.addEventListener('webglcontextlost', this._onContextLost);
    }

    if (!this.stageEl.parentElement) {
      containerEl.appendChild(this.stageEl);
    }

    this._initWebGL();
    this.hudCtx = this.hudCanvas.getContext('2d');
    return this;
  }

  _initWebGL() {
    if (!this.glCanvas || this.gl) return Boolean(this.gl);
    const attrs = {
      alpha: false,
      antialias: true,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: true,
    };
    const gl = this.glCanvas.getContext('webgl2', attrs) || this.glCanvas.getContext('webgl', attrs);
    if (!gl) {
      this.onFallbackNeeded?.('WebGL unavailable');
      return false;
    }

    const program = createProgram(gl);
    if (!program) {
      this.onFallbackNeeded?.('WebGL shader initialization failed');
      return false;
    }

    this.gl = gl;
    this.program = program;
    this.buffer = gl.createBuffer();
    this.posLoc = gl.getAttribLocation(program, 'a_pos');
    this.colorLoc = gl.getAttribLocation(program, 'a_color');
    this.resLoc = gl.getUniformLocation(program, 'u_resolution');
    return true;
  }

  unmount() {
    this.pianoHitQuads = [];
    if (this.stageEl?.parentElement) {
      this.stageEl.parentElement.removeChild(this.stageEl);
    }
    super.unmount();
  }

  dispose() {
    this.unmount();
    if (this.glCanvas) {
      this.glCanvas.removeEventListener('webglcontextlost', this._onContextLost);
    }
    if (this.gl) {
      if (this.buffer) this.gl.deleteBuffer(this.buffer);
      if (this.program) this.gl.deleteProgram(this.program);
      this.gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    this.gl = null;
    this.program = null;
    this.buffer = null;
    this.hudCtx = null;
    this.stageEl = null;
    this.glCanvas = null;
    this.hudCanvas = null;
  }

  _syncCanvases() {
    const target = this.stageEl ?? this.container;
    if (!target || !this.glCanvas || !this.hudCanvas || !this.hudCtx) {
      return { width: 800, height: 560, dpr: 1 };
    }
    const rect = target.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));
    const pixelW = Math.floor(width * dpr);
    const pixelH = Math.floor(height * dpr);

    if (this.glCanvas.width !== pixelW || this.glCanvas.height !== pixelH) {
      this.glCanvas.width = pixelW;
      this.glCanvas.height = pixelH;
    }
    if (this.hudCanvas.width !== pixelW || this.hudCanvas.height !== pixelH) {
      this.hudCanvas.width = pixelW;
      this.hudCanvas.height = pixelH;
    }

    this.hudCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.lastWidth = width;
    this.lastHeight = height;
    return { width, height, dpr };
  }

  hitTestPianoKey(clientX, clientY) {
    const target = this.hudCanvas ?? this.stageEl;
    if (!target) return null;
    const rect = target.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    // 1. Check projected 3D black-key polygons first (elevated above white keys)
    for (let i = this.pianoHitQuads.length - 1; i >= 0; i -= 1) {
      const zone = this.pianoHitQuads[i];
      if (!zone.isBlack) continue;
      if (zone.quads.some((q) => pointInQuad(x, y, q))) {
        return zone.midi;
      }
    }

    // 2. Check projected 3D white-key polygons
    for (let i = 0; i < this.pianoHitQuads.length; i += 1) {
      const zone = this.pianoHitQuads[i];
      if (zone.isBlack) continue;
      if (zone.quads.some((q) => pointInQuad(x, y, q))) {
        return zone.midi;
      }
    }

    // 3. Analytical deck unprojection fallback
    if (this.lastLayout && this.lastLaneSpans.length > 0) {
      const hit = unprojectScreenToDeck(x, y, this.lastLayout, 4);
      if (hit && hit.zNorm >= -0.22 && hit.zNorm <= 0.03) {
        const match = this.lastLaneSpans.find((s) => !s.isAccidental && hit.uNorm >= s.u0 && hit.uNorm <= s.u1);
        if (match) return match.midi;
      }
    }

    return null;
  }

  _emitDeckQuad(u0, u1, zNear, zFar, heightPx, rgb, alpha, layout, bgRgb) {
    const bl = projectDeckPoint(u0, zNear, heightPx, layout);
    const br = projectDeckPoint(u1, zNear, heightPx, layout);
    const tr = projectDeckPoint(u1, zFar, heightPx, layout);
    const tl = projectDeckPoint(u0, zFar, heightPx, layout);
    const fog = (bl.fog + tr.fog) * 0.5;
    this.batch.pushQuad(bl, br, tr, tl, shadeRgb(rgb, 1, fog, bgRgb), alpha);
  }

  _emitUprightQuad(u0, u1, z, hBottom, hTop, rgb, alpha, layout, bgRgb, zTop = z) {
    const bl = projectDeckPoint(u0, z, hBottom, layout);
    const br = projectDeckPoint(u1, z, hBottom, layout);
    const tr = projectDeckPoint(u1, zTop, hTop, layout);
    const tl = projectDeckPoint(u0, zTop, hTop, layout);
    const fog = Math.max(0.22, (bl.fog + tr.fog) * 0.5);
    this.batch.pushQuad(bl, br, tr, tl, shadeRgb(rgb, 1, fog, bgRgb), alpha);
  }

  _emitExtrudedPrismToBatch(targetBatch, u0, u1, zNear, zFar, hBottom, hTop, rgb, alpha, layout, bgRgb, unlit = false) {
    const bNearL = projectDeckPoint(u0, zNear, hBottom, layout);
    const bNearR = projectDeckPoint(u1, zNear, hBottom, layout);
    const bFarR = projectDeckPoint(u1, zFar, hBottom, layout);
    const bFarL = projectDeckPoint(u0, zFar, hBottom, layout);

    const tNearL = projectDeckPoint(u0, zNear, hTop, layout);
    const tNearR = projectDeckPoint(u1, zNear, hTop, layout);
    const tFarR = projectDeckPoint(u1, zFar, hTop, layout);
    const tFarL = projectDeckPoint(u0, zFar, hTop, layout);

    const fog = Math.max(0.15, (tNearL.fog + tFarR.fog) * 0.5);
    const effectiveBg = targetBatch === this.additiveBatch ? [0, 0, 0] : bgRgb;
    const effectiveFog = targetBatch === this.additiveBatch ? Math.max(0.45, fog) : fog;

    // Side faces facing inward toward the camera center
    if ((u0 + u1) * 0.5 < 0.5) {
      targetBatch.pushQuad(
        bNearR,
        bFarR,
        tFarR,
        tNearR,
        shadeRgb(rgb, unlit ? 1.0 : 0.72, effectiveFog, effectiveBg),
        alpha,
      );
    } else {
      targetBatch.pushQuad(
        bFarL,
        bNearL,
        tNearL,
        tFarL,
        shadeRgb(rgb, unlit ? 1.0 : 0.72, effectiveFog, effectiveBg),
        alpha,
      );
    }

    // Top face (brightest)
    targetBatch.pushQuad(
      tNearL,
      tNearR,
      tFarR,
      tFarL,
      shadeRgb(rgb, unlit ? 1.0 : 1.12, effectiveFog, effectiveBg),
      alpha,
    );

    // Front bevel face (facing player)
    targetBatch.pushQuad(
      bNearL,
      bNearR,
      tNearR,
      tNearL,
      shadeRgb(rgb, unlit ? 1.0 : 0.85, effectiveFog, effectiveBg),
      alpha,
    );

    return {
      topQuad: [tNearL, tNearR, tFarR, tFarL],
      frontQuad: [bNearL, bNearR, tNearR, tNearL],
      center: {
        x: (tNearL.x + tNearR.x + tFarR.x + tFarL.x) / 4,
        y: (tNearL.y + tNearR.y + tFarR.y + tFarL.y) / 4,
        scale: (tNearL.scale + tFarR.scale) * 0.5,
      },
    };
  }

  _emitExtrudedPrism(u0, u1, zNear, zFar, hBottom, hTop, rgb, alpha, layout, bgRgb) {
    return this._emitExtrudedPrismToBatch(this.batch, u0, u1, zNear, zFar, hBottom, hTop, rgb, alpha, layout, bgRgb);
  }

  render({ config, notes, songTime, bpm, activeMidiKeys, activeMidiByHand, detectedPitch, gameSnapshot, hitEffects }) {
    if (!this.glCanvas || !this.hudCanvas || !this.hudCtx) return;
    const { width, height, dpr } = this._syncCanvases();
    const isDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
    const palette = getStagePalette(isDark);
    const bgRgb = isDark ? [0.03, 0.047, 0.085] : [0.92, 0.94, 0.97];

    const stringCount = config.legend?.length ?? 4;
    const isStrings = config.id === 'strings';
    const isConcertina = config.id === 'concertina';
    const isCondensedPiano = config.id === 'piano' && config.layoutMode === 'condensed';
    const rowCount = config.rowCount ?? config.rows?.length ?? 3;
    const headerH = isStrings || isConcertina || isCondensedPiano ? 56 : 54;
    const footerH = config.id === 'piano' ? 124 : config.id === 'saxophone' ? 116 : isConcertina ? 52 : 40;
    const layout = createDeckLayout({ width, height, headerH, footerH, fovDepth: 2.15 });
    const rackMetrics = isStrings
      ? computeStringsRackMetrics(layout, stringCount)
      : isConcertina
        ? computeConcertinaRackMetrics(layout, rowCount)
        : isCondensedPiano
          ? computePianoManualRackMetrics(layout)
          : null;
    const laneSpans = computeNormalizedLaneSpans(config);
    this.lastLayout = layout;
    this.lastLaneSpans = laneSpans;

    const liveMidiSet = new Set(activeMidiKeys ?? []);
    const condensedKeyStates = isCondensedPiano
      ? resolveCondensedPianoKeyStates(config, liveMidiSet, activeMidiByHand)
      : null;
    const detectedMidiSet = new Set();
    if (detectedPitch && detectedPitch.confidence >= 0.6) {
      liveMidiSet.add(detectedPitch.nearestMidi);
      detectedMidiSet.add(detectedPitch.nearestMidi);
      for (const p of detectedPitch.detectedPitches ?? []) {
        const pm = p.nearestMidi ?? p.midi;
        liveMidiSet.add(pm);
        detectedMidiSet.add(pm);
      }
    }

    const activeLaneSet = new Set();
    const activeLaneColors = new Map();
    const activeStringIds = new Set();
    const highlightedConcertinaRows = new Map();
    const highlightedManualRows = new Map();
    if (isCondensedPiano) {
      for (const s of laneSpans) {
        const st = condensedKeyStates?.get(s.index);
        if (st?.lh || st?.rh) {
          activeLaneSet.add(s.index);
          const laneHex = st.lh && !st.rh ? '#34d399' : '#38bdf8';
          activeLaneColors.set(s.index, hexToRgb(laneHex));
          if (st.lh) highlightedManualRows.set(0, hexToRgb('#34d399'));
          if (st.rh) highlightedManualRows.set(1, hexToRgb('#38bdf8'));
        }
      }
    } else if (config.id === 'piano') {
      for (const s of laneSpans) {
        if (liveMidiSet.has(s.midi)) activeLaneSet.add(s.index);
      }
    } else if (detectedMidiSet.size > 0) {
      for (const n of notes) {
        if (Math.abs(n.startTime - songTime) <= 0.45 && detectedMidiSet.has(n.targetMidi)) {
          const nRgb = hexToRgb(n.color);
          if (n.stringId) activeStringIds.add(n.stringId);
          if (isConcertina && laneSpans[n.primaryLane]) {
            const hand = laneSpans[n.primaryLane].hand;
            for (const rIdx of n.activeRowIndices ?? [n.rowIndex]) {
              if (rIdx != null) highlightedConcertinaRows.set(`${hand}:${rIdx}`, nRgb);
            }
          }
          for (const idx of n.laneIndices ?? []) {
            activeLaneSet.add(idx);
            activeLaneColors.set(idx, nRgb);
          }
        }
      }
    }

    const waitSet = new Set((gameSnapshot?.waitNotes ?? []).map((n) => n.id));
    const targetLaneSet = new Set();
    const targetLaneColors = new Map();
    const targetStringIds = new Set();
    let waitPrimaryColor = null;
    for (const wn of gameSnapshot?.waitNotes ?? []) {
      const wnRgb = hexToRgb(wn.color);
      if (!waitPrimaryColor) waitPrimaryColor = wnRgb;
      if (wn.stringId) targetStringIds.add(wn.stringId);
      if (isCondensedPiano && Number.isInteger(wn.manualRowIndex)) {
        highlightedManualRows.set(wn.manualRowIndex, wnRgb);
      }
      if (isConcertina && laneSpans[wn.primaryLane]) {
        const hand = laneSpans[wn.primaryLane].hand;
        for (const rIdx of wn.activeRowIndices ?? [wn.rowIndex]) {
          if (rIdx != null) highlightedConcertinaRows.set(`${hand}:${rIdx}`, wnRgb);
        }
      }
      for (const idx of wn.laneIndices ?? []) {
        targetLaneSet.add(idx);
        targetLaneColors.set(idx, wnRgb);
      }
    }

    let imminentStringId = null;
    if (isStrings && targetStringIds.size === 0 && activeStringIds.size === 0) {
      for (let i = 0; i < notes.length; i += 1) {
        const n = notes[i];
        if (n.status !== 'pending') continue;
        if (n.startTime < songTime - 0.08) continue;
        if (n.startTime > songTime + 0.5) break;
        imminentStringId = n.stringId ?? null;
        break;
      }
    }
    const highlightedStringIds = new Set([...targetStringIds, ...activeStringIds]);
    if (imminentStringId) highlightedStringIds.add(imminentStringId);

    let activeDirection = gameSnapshot?.waitNotes?.[0]?.direction ?? null;
    if (isConcertina && !activeDirection) {
      for (let i = 0; i < notes.length; i += 1) {
        const n = notes[i];
        if (n.unscored) continue;
        if (n.endTime < songTime - 0.08) continue;
        if (n.startTime > songTime + 0.65) break;
        activeDirection = n.direction ?? null;
        if (laneSpans[n.primaryLane] && n.startTime <= songTime + 0.5) {
          for (const rIdx of n.activeRowIndices ?? [n.rowIndex]) {
            if (rIdx == null) continue;
            const handKey = `${laneSpans[n.primaryLane].hand}:${rIdx}`;
            if (!highlightedConcertinaRows.has(handKey)) {
              highlightedConcertinaRows.set(handKey, hexToRgb(n.color));
            }
          }
        }
        break;
      }
    } else if (isConcertina) {
      for (const n of notes) {
        if (n.status !== 'pending' || n.startTime < songTime - 0.08) continue;
        if (n.startTime > songTime + 0.5) break;
        if (laneSpans[n.primaryLane]) {
          for (const rIdx of n.activeRowIndices ?? [n.rowIndex]) {
            if (rIdx == null) continue;
            const handKey = `${laneSpans[n.primaryLane].hand}:${rIdx}`;
            if (!highlightedConcertinaRows.has(handKey)) {
              highlightedConcertinaRows.set(handKey, hexToRgb(n.color));
            }
          }
        }
      }
    }

    this.batch.reset();
    this.additiveBatch.reset();

    // 1. Horizon atmosphere glow & receding deck surface
    const deckNearZ = isStrings || isConcertina ? -0.025 : -0.02;
    const deckBaseRgb = isDark ? [0.06, 0.095, 0.175] : [0.88, 0.91, 0.96];
    this._emitDeckQuad(
      -0.04,
      1.04,
      -0.22,
      1.08,
      -2,
      isDark ? [0.04, 0.065, 0.125] : [0.8, 0.85, 0.92],
      1,
      layout,
      bgRgb,
    );
    this._emitDeckQuad(0, 1, deckNearZ, 1.02, 0, deckBaseRgb, 1, layout, bgRgb);

    // Neutral slate side rails (#252c3d with #3e4a63 inner edge trim in dark mode)
    const railRgb = hexToRgb(palette.hitLine);
    const sideRailRgb = isDark ? hexToRgb('#252c3d') : hexToRgb('#cbd5e1');
    const sideTrimRgb = isDark ? hexToRgb('#3e4a63') : hexToRgb('#94a3b8');
    this._emitExtrudedPrism(-0.025, 0, deckNearZ, 1.02, 0, 8, sideRailRgb, 0.96, layout, bgRgb);
    this._emitExtrudedPrism(1, 1.025, deckNearZ, 1.02, 0, 8, sideRailRgb, 0.96, layout, bgRgb);
    this._emitExtrudedPrism(-0.005, 0, deckNearZ, 1.02, 0, 8.5, sideTrimRgb, 0.98, layout, bgRgb);
    this._emitExtrudedPrism(1, 1.005, deckNearZ, 1.02, 0, 8.5, sideTrimRgb, 0.98, layout, bgRgb);

    // 2. Perspective lane strips + active lane illumination beams
    const laneNearZ = 0;
    for (let i = 0; i < laneSpans.length; i += 1) {
      const s = laneSpans[i];
      if (config.id === 'piano' && s.isAccidental) continue;
      const laneRgb =
        isConcertina && (s.isReach || s.isAccidental)
          ? isDark
            ? [0.042, 0.065, 0.125]
            : [0.81, 0.85, 0.92]
          : s.isAccidental
            ? isDark
              ? [0.11, 0.14, 0.24]
              : [0.86, 0.89, 0.98]
            : i % 2 === 0
              ? isDark
                ? [0.07, 0.11, 0.2]
                : [0.97, 0.98, 1.0]
              : isDark
                ? [0.085, 0.13, 0.23]
                : [0.93, 0.95, 0.98];

      this._emitDeckQuad(s.u0, s.u1, laneNearZ, 1.0, 0.4, laneRgb, 1, layout, bgRgb);

      // Subtle lane divider groove
      this._emitDeckQuad(
        s.u0,
        s.u0 + 0.003,
        laneNearZ,
        1.0,
        0.6,
        isDark ? [0.22, 0.3, 0.44] : [0.65, 0.72, 0.82],
        0.55,
        layout,
        bgRgb,
      );

      if (activeLaneSet.has(s.index) || targetLaneSet.has(s.index)) {
        const beamRgb = targetLaneColors.get(s.index) ?? activeLaneColors.get(s.index) ?? hexToRgb(s.color);
        this._emitDeckQuad(s.u0 + 0.004, s.u1 - 0.004, laneNearZ, 0.88, 0.8, beamRgb, 0.24, layout, bgRgb);
      }
    }

    const hudLabels = [];

    // Concertina dark Center Bellows Channel + floor bellows zones & [AIR] cues
    if (isConcertina && laneSpans.length >= 10) {
      const chU0 = laneSpans[4].u1;
      const chU1 = laneSpans[5].u0;
      const chCenterU = (chU0 + chU1) * 0.5;
      const channelRgb = isDark ? [0.022, 0.035, 0.072] : [0.76, 0.81, 0.89];
      this._emitDeckQuad(chU0, chU1, laneNearZ, 1.0, -0.35, channelRgb, 1, layout, bgRgb);
      this._emitDeckQuad(chU0, chU0 + 0.004, laneNearZ, 1.0, 1.2, sideTrimRgb, 0.95, layout, bgRgb);
      this._emitDeckQuad(chU1 - 0.004, chU1, laneNearZ, 1.0, 1.2, sideTrimRgb, 0.95, layout, bgRgb);

      for (const zone of config.bellowsZones ?? []) {
        const z0 = Math.max(0, (zone.startTime - songTime) / this.lookaheadSec);
        const z1 = Math.min(1, (zone.endTime - songTime) / this.lookaheadSec);
        if (z1 <= 0 || z0 >= 1 || z1 <= z0) continue;
        const zoneRgb = hexToRgb(zone.direction === 'pull' ? '#00b4ff' : '#ff6b2b');
        this._emitDeckQuad(0, chU0, z0, z1, 0.55, zoneRgb, 0.11, layout, bgRgb);
        this._emitDeckQuad(chU1, 1, z0, z1, 0.55, zoneRgb, 0.11, layout, bgRgb);
        this._emitDeckQuad(chU0 + 0.004, chU1 - 0.004, z0, z1, 0.2, zoneRgb, 0.24, layout, bgRgb);

        const stepZ = 0.22;
        for (let zChev = Math.max(0.06, z0 + 0.06); zChev <= Math.min(0.95, z1 - 0.02); zChev += stepZ) {
          hudLabels.push({
            kind: 'concertina-chevron',
            direction: zone.direction,
            center: projectDeckPoint(chCenterU, zChev, 1.2, layout),
          });
        }
      }

      for (const cue of config.airCues ?? []) {
        const zCue = (cue.timeSec - songTime) / this.lookaheadSec;
        if (zCue < -0.015 || zCue > 1.02) continue;
        const airRgb = [0.96, 0.62, 0.04];
        this._emitDeckQuad(0, 1, Math.max(0, zCue), Math.min(1.02, zCue + 0.016), 1.8, airRgb, 0.85, layout, bgRgb);
        hudLabels.push({
          kind: 'concertina-air',
          cue,
          center: projectDeckPoint(chCenterU, Math.max(0.01, zCue + 0.008), 8, layout),
        });
      }
    }

    // Piano black-key lane guide stripes
    if (config.id === 'piano') {
      for (const s of laneSpans) {
        if (!s.isAccidental) continue;
        this._emitDeckQuad(
          s.u0,
          s.u1,
          0,
          1.0,
          0.8,
          isDark ? [0.04, 0.06, 0.12] : [0.78, 0.82, 0.9],
          0.65,
          layout,
          bgRgb,
        );
      }
    }

    // Saxophone LH / RH center divider rail
    if (config.id === 'saxophone' && laneSpans.length >= 7) {
      const splitU = (laneSpans[5].u1 + laneSpans[6].u0) * 0.5;
      this._emitExtrudedPrism(splitU - 0.005, splitU + 0.005, 0, 1.0, 0, 3, railRgb, 0.85, layout, bgRgb);
    }

    // 3. 3D Beat & Measure fretbars across the tilted deck
    const secPerBeat = 60 / Math.max(30, bpm || 120);
    const minBeat = Math.floor((songTime - 0.1) / secPerBeat);
    const maxBeat = Math.ceil((songTime + this.lookaheadSec + 0.2) / secPerBeat);
    for (let b = minBeat; b <= maxBeat; b += 1) {
      const z = (b * secPerBeat - songTime) / this.lookaheadSec;
      if (z < 0 || z > 1) continue;
      const isMeasure = b % 4 === 0;
      const fretRgb = isDark ? [0.58, 0.65, 0.78] : [0.35, 0.42, 0.55];
      this._emitDeckQuad(0, 1, z, z + (isMeasure ? 0.011 : 0.005), 1, fretRgb, isMeasure ? 0.55 : 0.24, layout, bgRgb);
    }

    // 4. Strike line bar at z = 0 (Sax/Classic Piano; Strings, Concertina & Condensed Piano render upright racks below)
    const strikeRgb = gameSnapshot?.isWaiting && waitPrimaryColor ? waitPrimaryColor : railRgb;
    if (!isStrings && !isConcertina && !isCondensedPiano) {
      this._emitExtrudedPrism(0, 1, -0.014, 0.014, 0, 4.5, strikeRgb, 0.95, layout, bgRgb);
    }

    // 5. Sort visible notes far-to-near (painter's order) and emit 3D sustains + extruded gems / upright hurdles
    const maxVisibleTime = songTime + this.lookaheadSec + 0.25;
    const minVisibleTime = songTime - 0.35;
    const visibleNotes = [];
    for (let i = 0; i < notes.length; i += 1) {
      const note = notes[i];
      if (note.endTime < minVisibleTime) continue;
      if (note.startTime > maxVisibleTime) break;
      visibleNotes.push(note);
    }
    visibleNotes.sort((a, b) => b.startTime - a.startTime || (a.unscored ? -1 : 1));

    if (isStrings) {
      const renderStringsBlock = (note) => {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear < -0.06 || zNear > 1.06) return;
        const zEnd = Math.min(1.06, Math.max(zNear + 0.045, (note.endTime - songTime) / this.lookaheadSec));
        const isWaitingTarget = waitSet.has(note.id);
        const alpha = note.status === 'miss' ? 0.32 : note.status === 'perfect' || note.status === 'good' ? 0.52 : 1;
        this._emitStringsNoteBlock(note, {
          zNear,
          zEnd,
          alpha,
          isWaitingTarget,
          config,
          laneSpans,
          rackMetrics,
          layout,
          bgRgb,
          isDark,
          hudLabels,
        });
      };

      // Approaching blocks behind the z = 0 upright bottom string gate
      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear > 0.012) {
          renderStringsBlock(note);
        }
      }

      // Upright bottom string gate at z = 0
      this._emitStringsBottomGate({
        config,
        rackMetrics,
        highlightedStringIds,
        railRgb,
        layout,
        bgRgb,
        isDark,
      });

      // Blocks currently aligned at the z = 0 strike gate render cleanly in front
      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear <= 0.012) {
          renderStringsBlock(note);
        }
      }
    } else if (isConcertina) {
      const groupNotes = new Map();
      for (const n of visibleNotes) {
        if (!n.chordGroupId) continue;
        let arr = groupNotes.get(n.chordGroupId);
        if (!arr) {
          arr = [];
          groupNotes.set(n.chordGroupId, arr);
        }
        arr.push(n);
      }

      const renderConcertinaNote = (note) => {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear < -0.06 || zNear > 1.06) return;
        const zEnd = Math.min(1.06, Math.max(zNear + 0.045, (note.endTime - songTime) / this.lookaheadSec));
        const isWaitingTarget = waitSet.has(note.id);
        const baseAlpha =
          note.status === 'miss' ? 0.32 : note.status === 'perfect' || note.status === 'good' ? 0.52 : 1;
        const alpha = note.unscored ? baseAlpha * 0.8 : baseAlpha;

        if (!note.unscored && note.chordGroupId && !note.mergedIntoColumnCard) {
          const siblings = groupNotes.get(note.chordGroupId) ?? [];
          if (siblings.length > 1) {
            this._emitConcertinaChordTieBar(siblings, {
              zNear,
              alpha,
              laneSpans,
              rackMetrics,
              layout,
              bgRgb,
            });
          }
        }

        if (note.mergedIntoColumnCard) return;

        this._emitConcertinaNoteHurdle(note, {
          zNear,
          zEnd,
          alpha,
          isWaitingTarget,
          laneSpans,
          rackMetrics,
          layout,
          bgRgb,
          isDark,
          hudLabels,
        });
      };

      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear > 0.012) renderConcertinaNote(note);
      }

      this._emitConcertinaBottomGate({
        config,
        laneSpans,
        rackMetrics,
        highlightedConcertinaRows,
        layout,
        bgRgb,
        isDark,
      });

      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear <= 0.012) renderConcertinaNote(note);
      }
    } else if (isCondensedPiano) {
      const renderManualBlock = (note) => {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear < -0.05 || zNear > 1.06) return;
        const zEnd = Math.min(1.06, Math.max(zNear + 0.045, (note.endTime - songTime) / this.lookaheadSec));
        const isWaitingTarget = waitSet.has(note.id);
        const alpha = note.status === 'miss' ? 0.32 : note.status === 'perfect' || note.status === 'good' ? 0.52 : 1;
        this._emitPianoManualNoteBlock(note, {
          zNear,
          zEnd,
          alpha,
          isWaitingTarget,
          laneSpans,
          rackMetrics,
          layout,
          bgRgb,
          isDark,
          hudLabels,
        });
      };

      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear > 0.012) renderManualBlock(note);
      }

      this._emitPianoManualBottomGate({
        config,
        rackMetrics,
        highlightedManualRows,
        layout,
        bgRgb,
        isDark,
      });

      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear <= 0.012) renderManualBlock(note);
      }
    } else {
      for (const note of visibleNotes) {
        const zNear = (note.startTime - songTime) / this.lookaheadSec;
        if (zNear < -0.05 || zNear > 1.06) continue;
        const zEnd = Math.min(1.06, Math.max(zNear + 0.045, (note.endTime - songTime) / this.lookaheadSec));
        const isWaitingTarget = waitSet.has(note.id);
        const alpha = note.status === 'miss' ? 0.32 : note.status === 'perfect' || note.status === 'good' ? 0.52 : 1;
        const noteRgb = hexToRgb(note.color);
        const gemDepth = 0.046;

        if (config.id === 'saxophone' && note.openNote) {
          const l1 = laneSpans[2];
          const r3 = laneSpans[8];
          if (l1 && r3) {
            const arch = this._emitExtrudedPrism(
              l1.u0 + 0.008,
              r3.u1 - 0.008,
              zNear,
              Math.min(1.04, zNear + gemDepth),
              2,
              15,
              [0.66, 0.33, 0.97],
              alpha * 0.88,
              layout,
              bgRgb,
            );
            hudLabels.push({
              kind: 'sax-open',
              note,
              alpha,
              center: arch.center,
            });
          }
          continue;
        }

        const activeLanes = config.id === 'saxophone' ? (note.laneIndices ?? []) : [note.primaryLane];
        if (activeLanes.length === 0) continue;

        if (config.id === 'saxophone' && activeLanes.length > 1) {
          const first = laneSpans[activeLanes[0]];
          const last = laneSpans[activeLanes[activeLanes.length - 1]];
          if (first && last) {
            this._emitExtrudedPrism(
              first.uCenter,
              last.uCenter,
              zNear + gemDepth * 0.35,
              Math.min(1.04, zNear + gemDepth * 0.65),
              4,
              10,
              noteRgb,
              alpha * 0.85,
              layout,
              bgRgb,
            );
          }
        }

        for (const laneIdx of activeLanes) {
          const span = laneSpans[laneIdx];
          if (!span) continue;
          const inset = config.id === 'piano' ? span.uWidth * 0.08 : span.uWidth * 0.14;
          const u0 = span.u0 + inset;
          const u1 = span.u1 - inset;

          // 3D Sustain Ribbon along the deck
          if (zEnd - zNear > 0.06) {
            const tailInset = (u1 - u0) * 0.28;
            this._emitExtrudedPrism(
              u0 + tailInset,
              u1 - tailInset,
              zNear + gemDepth * 0.6,
              zEnd,
              1.5,
              7,
              noteRgb,
              alpha * 0.55,
              layout,
              bgRgb,
            );
          }

          const gemRgb = config.id === 'saxophone' && span.isAccidental ? [0.96, 0.62, 0.04] : noteRgb;
          const gemHeight = isWaitingTarget ? 22 : 17;
          const prism = this._emitExtrudedPrism(
            u0,
            u1,
            zNear,
            Math.min(1.05, zNear + gemDepth),
            1.5,
            gemHeight,
            gemRgb,
            alpha,
            layout,
            bgRgb,
          );

          hudLabels.push({
            kind: config.id,
            note,
            span,
            laneIdx,
            alpha,
            isWaitingTarget,
            center: prism.center,
          });
        }
      }
    }

    // 6. Hit effects along strike bar / upright string gate
    for (const eff of hitEffects ?? []) {
      const effRgb = hexToRgb(eff.color);
      if (isStrings) {
        const legend = config.legend ?? [];
        const effStrIdx = Number.isInteger(eff.stringIndex)
          ? eff.stringIndex
          : Math.max(
              0,
              legend.findIndex((s) => s.id === eff.stringId),
            );
        const effRow = stringCount - 1 - Math.max(0, Math.min(stringCount - 1, effStrIdx));
        const hCenter = rackMetrics.hForRow(effRow);
        const halfPulse = 5 + (1 - eff.life) * 4;
        if (eff.openNote) {
          const expandU = (1 - eff.life) * 0.015;
          this._emitExtrudedPrism(
            0.008 - expandU,
            0.992 + expandU,
            -0.005,
            0.006,
            Math.max(1, hCenter - halfPulse),
            hCenter + halfPulse,
            effRgb,
            Math.max(0, eff.life * 0.85),
            layout,
            bgRgb,
          );
          continue;
        }
        for (const laneIdx of eff.laneIndices ?? []) {
          const span = laneSpans[laneIdx];
          if (!span) continue;
          const expandU = (1 - eff.life) * 0.02;
          this._emitExtrudedPrism(
            span.u0 - expandU,
            span.u1 + expandU,
            -0.005,
            0.006,
            Math.max(1, hCenter - halfPulse),
            hCenter + halfPulse,
            effRgb,
            Math.max(0, eff.life * 0.85),
            layout,
            bgRgb,
          );
        }
        continue;
      }
      if (isConcertina) {
        const effRows =
          Array.isArray(eff.activeRowIndices) && eff.activeRowIndices.length > 0
            ? eff.activeRowIndices
            : [eff.rowIndex ?? 1];
        for (const rIdx of effRows) {
          const effRow = Math.max(0, Math.min(rowCount - 1, Number(rIdx)));
          const hCenter = rackMetrics.hForRowIndex(effRow);
          const halfPulse = 4 + (1 - eff.life) * 4;
          for (const laneIdx of eff.laneIndices ?? []) {
            const span = laneSpans[laneIdx];
            if (!span) continue;
            const expandU = (1 - eff.life) * 0.015;
            this._emitExtrudedPrism(
              span.u0 - expandU,
              span.u1 + expandU,
              -0.005,
              0.006,
              Math.max(1, hCenter - halfPulse),
              hCenter + halfPulse,
              effRgb,
              Math.max(0, eff.life * 0.85),
              layout,
              bgRgb,
            );
          }
        }
        continue;
      }
      if (isCondensedPiano) {
        const span = laneSpans[eff.laneIndices?.[0] ?? 0];
        if (span) {
          const effRow = eff.manualRowIndex ?? 1;
          const hCenter = rackMetrics.hForRowIndex(effRow);
          const halfPulse = 4 + (1 - eff.life) * 4;
          const expand = (1 - eff.life) * 0.02;
          this._emitExtrudedPrism(
            span.u0 - expand,
            span.u1 + expand,
            -0.005,
            0.006,
            Math.max(1, hCenter - halfPulse),
            hCenter + halfPulse,
            effRgb,
            Math.max(0, eff.life * 0.85),
            layout,
            bgRgb,
          );
        }
        continue;
      }
      const targets = eff.openNote ? [5] : (eff.laneIndices ?? []);
      for (const laneIdx of targets) {
        const span = laneSpans[laneIdx];
        if (!span) continue;
        const expand = (1 - eff.life) * 0.025;
        this._emitExtrudedPrism(
          span.u0 - expand,
          span.u1 + expand,
          -0.025,
          0.035,
          0,
          12 + eff.life * 20,
          effRgb,
          Math.max(0, eff.life * 0.72),
          layout,
          bgRgb,
        );
      }
    }

    // 7. Front Receptor / Keybed 3D Geometry
    this.pianoHitQuads = [];
    if (config.id === 'piano') {
      // White keys first
      for (const s of laneSpans) {
        if (s.isAccidental) continue;
        const st = isCondensedPiano ? condensedKeyStates?.get(s.index) : null;
        const pressed = isCondensedPiano ? Boolean(st?.lh || st?.rh) : liveMidiSet.has(s.midi);
        const keyH = pressed ? 3 : 7;
        let prism;
        if (isCondensedPiano && st?.lh && st?.rh) {
          const uMid = (s.u0 + s.u1) * 0.5;
          const pLeft = this._emitExtrudedPrism(
            s.u0 + 0.001,
            uMid,
            -0.18,
            -0.012,
            0,
            keyH,
            [0.2, 0.83, 0.6],
            1,
            layout,
            bgRgb,
          );
          const pRight = this._emitExtrudedPrism(
            uMid,
            s.u1 - 0.001,
            -0.18,
            -0.012,
            0,
            keyH,
            [0.22, 0.74, 0.97],
            1,
            layout,
            bgRgb,
          );
          prism = {
            topQuad: pLeft.topQuad,
            frontQuad: pLeft.frontQuad,
            secondQuads: [pRight.topQuad, pRight.frontQuad],
            center: { x: (pLeft.center.x + pRight.center.x) * 0.5, y: pLeft.center.y, scale: pLeft.center.scale },
          };
        } else {
          const keyRgb = pressed ? (st?.lh && !st?.rh ? [0.2, 0.83, 0.6] : [0.22, 0.74, 0.97]) : [0.95, 0.97, 0.99];
          prism = this._emitExtrudedPrism(s.u0 + 0.001, s.u1 - 0.001, -0.18, -0.012, 0, keyH, keyRgb, 1, layout, bgRgb);
        }
        this.pianoHitQuads.push({
          midi: s.midi,
          isBlack: false,
          quads: [prism.topQuad, prism.frontQuad, ...(prism.secondQuads ?? [])],
          center: prism.center,
          span: s,
          pressed,
        });
      }
      // Black keys on top
      for (const s of laneSpans) {
        if (!s.isAccidental) continue;
        const st = isCondensedPiano ? condensedKeyStates?.get(s.index) : null;
        const pressed = isCondensedPiano ? Boolean(st?.lh || st?.rh) : liveMidiSet.has(s.midi);
        const keyH = pressed ? 10 : 15;
        let prism;
        if (isCondensedPiano && st?.lh && st?.rh) {
          const uMid = (s.u0 + s.u1) * 0.5;
          const pLeft = this._emitExtrudedPrism(
            s.u0,
            uMid,
            -0.12,
            -0.012,
            6,
            keyH,
            [0.06, 0.72, 0.51],
            1,
            layout,
            bgRgb,
          );
          const pRight = this._emitExtrudedPrism(
            uMid,
            s.u1,
            -0.12,
            -0.012,
            6,
            keyH,
            [0.75, 0.52, 0.99],
            1,
            layout,
            bgRgb,
          );
          prism = {
            topQuad: pLeft.topQuad,
            frontQuad: pLeft.frontQuad,
            secondQuads: [pRight.topQuad, pRight.frontQuad],
            center: { x: (pLeft.center.x + pRight.center.x) * 0.5, y: pLeft.center.y, scale: pLeft.center.scale },
          };
        } else {
          const keyRgb = pressed ? (st?.lh && !st?.rh ? [0.06, 0.72, 0.51] : [0.75, 0.52, 0.99]) : [0.09, 0.13, 0.22];
          prism = this._emitExtrudedPrism(s.u0, s.u1, -0.12, -0.012, 6, keyH, keyRgb, 1, layout, bgRgb);
        }
        this.pianoHitQuads.push({
          midi: s.midi,
          isBlack: true,
          quads: [prism.topQuad, prism.frontQuad, ...(prism.secondQuads ?? [])],
          center: prism.center,
          span: s,
          pressed,
        });
      }
    } else if (isStrings || isConcertina) {
      // Low-profile finger / column receptor tabs tucked cleanly in front of the upright gate
      for (const s of laneSpans) {
        const isLit = targetLaneSet.has(s.index) || activeLaneSet.has(s.index);
        const idleRgb =
          isConcertina && s.isReach
            ? isDark
              ? [0.1, 0.14, 0.24]
              : [0.64, 0.7, 0.8]
            : isDark
              ? [0.15, 0.22, 0.34]
              : [0.72, 0.78, 0.87];
        const recRgb = targetLaneColors.get(s.index) ?? activeLaneColors.get(s.index) ?? idleRgb;
        this._emitExtrudedPrism(
          s.u0 + 0.006,
          s.u1 - 0.006,
          -0.022,
          -0.004,
          0,
          isLit ? 4.5 : 2.0,
          recRgb,
          0.95,
          layout,
          bgRgb,
        );
      }
    } else {
      const saxDyDz = (layout.depthSpan * layout.fovDepth) / (1 - layout.farScale);
      const saxTabNear = -Math.min(0.06, 26 / Math.max(200, saxDyDz));
      for (const s of laneSpans) {
        const isLit = targetLaneSet.has(s.index) || activeLaneSet.has(s.index);
        const recRgb =
          targetLaneColors.get(s.index) ??
          activeLaneColors.get(s.index) ??
          (isDark ? [0.15, 0.22, 0.34] : [0.72, 0.78, 0.87]);
        this._emitExtrudedPrism(
          s.u0 + 0.006,
          s.u1 - 0.006,
          saxTabNear,
          -0.008,
          0,
          isLit ? 10 : 5,
          recRgb,
          0.95,
          layout,
          bgRgb,
        );
      }
    }

    // 8. Flush WebGL frame
    if (this.gl && this.program && this.buffer) {
      const gl = this.gl;
      gl.viewport(0, 0, Math.floor(width * dpr), Math.floor(height * dpr));
      gl.clearColor(bgRgb[0], bgRgb[1], bgRgb[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      gl.useProgram(this.program);
      gl.uniform2f(this.resLoc, width, height);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        this.batch.data.subarray(0, this.batch.vertexCount * this.batch.floatsPerVertex),
        gl.DYNAMIC_DRAW,
      );

      const stride = this.batch.floatsPerVertex * Float32Array.BYTES_PER_ELEMENT;
      gl.enableVertexAttribArray(this.posLoc);
      gl.vertexAttribPointer(this.posLoc, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(this.colorLoc);
      gl.vertexAttribPointer(this.colorLoc, 4, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
      gl.drawArrays(gl.TRIANGLES, 0, this.batch.vertexCount);

      if (this.additiveBatch.vertexCount > 0) {
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE ?? 1);
        gl.bufferData(
          gl.ARRAY_BUFFER,
          this.additiveBatch.data.subarray(0, this.additiveBatch.vertexCount * this.additiveBatch.floatsPerVertex),
          gl.DYNAMIC_DRAW,
        );
        gl.drawArrays(gl.TRIANGLES, 0, this.additiveBatch.vertexCount);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      }
    }

    const upcomingAirCue = isConcertina
      ? ((config.airCues ?? []).find((cue) => cue.timeSec >= songTime - 0.1 && cue.timeSec <= songTime + 2.6) ?? null)
      : null;

    // 9. Crisp 2D HUD Overlay (Strings/Concertina badges, headers, gauges)
    this._renderHudOverlay(this.hudCtx, {
      width,
      height,
      headerH,
      layout,
      rackMetrics,
      highlightedStringIds,
      highlightedConcertinaRows,
      highlightedManualRows,
      activeMidiKeys: liveMidiSet,
      activeDirection,
      upcomingAirCue,
      laneSpans,
      config,
      hudLabels,
      detectedPitch,
      gameSnapshot,
      palette,
      isDark,
    });
  }

  _emitPianoManualBottomGate({ config, rackMetrics, highlightedManualRows, layout, bgRgb, isDark }) {
    const manuals = config.manuals ?? [];
    const gateRgb = isDark ? [0.025, 0.04, 0.085] : [0.85, 0.89, 0.94];
    const postRgb = isDark ? hexToRgb('#252c3d') : hexToRgb('#cbd5e1');
    const postTrimRgb = isDark ? hexToRgb('#3e4a63') : hexToRgb('#94a3b8');

    this._emitUprightQuad(0, 1, 0, rackMetrics.frameBottomH, rackMetrics.frameTopH, gateRgb, 0.1, layout, bgRgb);
    for (const [pU0, pU1, trimColor] of [
      [-0.012, 0, postRgb],
      [1, 1.012, postRgb],
      [-0.003, 0, postTrimRgb],
      [1, 1.003, postTrimRgb],
    ]) {
      this._emitExtrudedPrism(
        pU0,
        pU1,
        -0.004,
        0.004,
        rackMetrics.frameBottomH,
        rackMetrics.frameTopH,
        trimColor,
        0.95,
        layout,
        bgRgb,
      );
    }

    for (let rowIdx = 0; rowIdx < 2; rowIdx += 1) {
      const m = manuals[rowIdx];
      const hCenter = rackMetrics.hForRowIndex(rowIdx);
      const hitRgb = highlightedManualRows.get(rowIdx) ?? null;
      const isLit = Boolean(hitRgb);
      const barRgb = hitRgb ?? hexToRgb(m?.color ?? (rowIdx === 0 ? '#34d399' : '#38bdf8'));
      const halfH = isLit ? rackMetrics.rowPitchH * 0.22 : rackMetrics.rowPitchH * 0.12;
      this._emitExtrudedPrism(
        0,
        1,
        -0.003,
        0.003,
        hCenter - halfH,
        hCenter + halfH,
        barRgb,
        isLit ? 0.95 : 0.28,
        layout,
        bgRgb,
      );
    }
  }

  _emitPianoManualNoteBlock(
    note,
    { zNear, zEnd, alpha, isWaitingTarget, laneSpans, rackMetrics, layout, bgRgb, isDark, hudLabels },
  ) {
    const span = laneSpans[note.primaryLane];
    if (!span) return;
    const activeRow = note.manualRowIndex ?? (note.manualHand === 'lh' ? 0 : 1);
    const inset = span.uWidth * 0.06;
    const u0 = span.u0 + inset;
    const u1 = span.u1 - inset;
    const noteRgb = hexToRgb(note.color);

    if (zEnd > zNear + 0.025) {
      const tailInset = (u1 - u0) * 0.28;
      const tailH = rackMetrics.hForRowIndex(activeRow);
      this._emitExtrudedPrism(
        u0 + tailInset,
        u1 - tailInset,
        zNear + 0.008,
        zEnd,
        tailH - 2.0,
        tailH + 2.0,
        noteRgb,
        alpha * 0.5,
        layout,
        bgRgb,
      );
    }

    const cardRgb = isDark ? [0.03, 0.048, 0.095] : [0.91, 0.94, 0.98];
    this._emitUprightQuad(
      u0,
      u1,
      zNear + 0.005,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      cardRgb,
      alpha * 0.88,
      layout,
      bgRgb,
    );

    const bracketW = Math.max(0.0035, (u1 - u0) * 0.075);
    const frameRgb = isWaitingTarget ? noteRgb : isDark ? hexToRgb('#3e4a63') : hexToRgb('#64748b');
    this._emitExtrudedPrism(
      u0,
      u0 + bracketW,
      zNear,
      Math.min(1.06, zNear + 0.007),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      frameRgb,
      alpha * 0.88,
      layout,
      bgRgb,
    );
    this._emitExtrudedPrism(
      u1 - bracketW,
      u1,
      zNear,
      Math.min(1.06, zNear + 0.007),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      frameRgb,
      alpha * 0.88,
      layout,
      bgRgb,
    );

    const rowU0 = u0 + bracketW * 1.1;
    const rowU1 = u1 - bracketW * 1.1;
    for (let row = 0; row < 2; row += 1) {
      const hCenter = rackMetrics.hForRowIndex(row);
      if (row === activeRow) {
        this._emitExtrudedPrism(
          rowU0,
          rowU1,
          zNear - 0.001,
          Math.min(1.06, zNear + 0.007),
          hCenter - rackMetrics.activeHalfH,
          hCenter + rackMetrics.activeHalfH,
          noteRgb,
          alpha,
          layout,
          bgRgb,
        );
      } else {
        const wireRgb = isDark ? [0.22, 0.28, 0.38] : [0.6, 0.66, 0.75];
        this._emitUprightQuad(
          rowU0,
          rowU1,
          zNear + 0.002,
          hCenter - rackMetrics.inactiveHalfH,
          hCenter + rackMetrics.inactiveHalfH,
          wireRgb,
          alpha * 0.45,
          layout,
          bgRgb,
        );
      }
    }

    const topCenter = projectDeckPoint((u0 + u1) * 0.5, zNear, rackMetrics.frameTopH + 2, layout);
    hudLabels.push({
      kind: 'piano-manual',
      note,
      alpha,
      isWaitingTarget,
      center: topCenter,
    });
  }

  _emitConcertinaBottomGate({ config, laneSpans, rackMetrics, highlightedConcertinaRows, layout, bgRgb, isDark }) {
    if (laneSpans.length < 10) return;
    const rows = config.rows ?? [];
    const rCount = rackMetrics.rowCount;
    const gateRgb = isDark ? [0.025, 0.04, 0.085] : [0.85, 0.89, 0.94];
    const postRgb = isDark ? hexToRgb('#252c3d') : hexToRgb('#cbd5e1');
    const postTrimRgb = isDark ? hexToRgb('#3e4a63') : hexToRgb('#94a3b8');
    const idleRowRgb = isDark ? hexToRgb('#64748b') : hexToRgb('#64748b');

    const lhU0 = laneSpans[0].u0;
    const lhU1 = laneSpans[4].u1;
    const rhU0 = laneSpans[5].u0;
    const rhU1 = laneSpans[9].u1;

    // Subtle upright backdrops on Left and Right stacks separately (leaving Center Bellows Channel open)
    this._emitUprightQuad(lhU0, lhU1, 0, rackMetrics.frameBottomH, rackMetrics.frameTopH, gateRgb, 0.1, layout, bgRgb);
    this._emitUprightQuad(rhU0, rhU1, 0, rackMetrics.frameBottomH, rackMetrics.frameTopH, gateRgb, 0.1, layout, bgRgb);

    for (const [pU0, pU1, trimColor] of [
      [-0.01, 0, postRgb],
      [1, 1.01, postRgb],
      [-0.003, 0, postTrimRgb],
      [1, 1.003, postTrimRgb],
      [lhU1, lhU1 + 0.004, postTrimRgb],
      [rhU0 - 0.004, rhU0, postTrimRgb],
    ]) {
      this._emitExtrudedPrism(
        pU0,
        pU1,
        -0.004,
        0.004,
        rackMetrics.frameBottomH,
        rackMetrics.frameTopH,
        trimColor,
        0.95,
        layout,
        bgRgb,
      );
    }

    for (let rowIdx = 0; rowIdx < rCount; rowIdx += 1) {
      if (!rows[rowIdx]) continue;
      const hCenter = rackMetrics.hForRowIndex(rowIdx);
      for (const [hand, uStart, uEnd] of [
        ['lh', lhU0, lhU1],
        ['rh', rhU0, rhU1],
      ]) {
        const hitRgb = highlightedConcertinaRows.get(`${hand}:${rowIdx}`) ?? null;
        const isLit = Boolean(hitRgb);
        const halfH = isLit ? rackMetrics.rowPitchH * 0.21 : rackMetrics.rowPitchH * 0.12;
        const barRgb = hitRgb ?? idleRowRgb;
        const alpha = isLit ? 0.95 : 0.3;
        this._emitExtrudedPrismToBatch(
          this.batch,
          uStart,
          uEnd,
          -0.003,
          0.003,
          hCenter - halfH,
          hCenter + halfH,
          barRgb,
          alpha,
          layout,
          bgRgb,
          isLit,
        );
      }
    }
  }

  _emitConcertinaChordTieBar(siblings, { zNear, alpha, laneSpans, rackMetrics, layout, bgRgb }) {
    let minU = 1;
    let maxU = 0;
    let totalH = 0;
    let count = 0;
    for (const sib of siblings) {
      const span = laneSpans[sib.primaryLane];
      if (!span) continue;
      if (span.uCenter < minU) minU = span.uCenter;
      if (span.uCenter > maxU) maxU = span.uCenter;
      totalH += rackMetrics.hForRowIndex(sib.rowIndex ?? 1);
      count += 1;
    }
    if (count < 2 || maxU <= minU) return;
    const tieRgb = hexToRgb(siblings[0].color);
    const avgH = totalH / count;
    const zTie = zNear + rackMetrics.zTiltForHeight(avgH) + 0.003;
    this._emitExtrudedPrismToBatch(
      this.batch,
      minU,
      maxU,
      zTie,
      Math.min(1.06, zTie + 0.006),
      avgH - 1.6,
      avgH + 1.6,
      tieRgb,
      alpha * 0.82,
      layout,
      bgRgb,
      true,
    );
  }

  _emitConcertinaNoteHurdle(
    note,
    { zNear, zEnd, alpha, isWaitingTarget, laneSpans, rackMetrics, layout, bgRgb, isDark, hudLabels },
  ) {
    const span = laneSpans[note.primaryLane];
    if (!span) return;

    const rCount = rackMetrics.rowCount;
    const activeRows =
      Array.isArray(note.activeRowIndices) && note.activeRowIndices.length > 0
        ? note.activeRowIndices.map((r) => Math.max(0, Math.min(rCount - 1, Number(r))))
        : [Math.max(0, Math.min(rCount - 1, Number(note.rowIndex ?? 1)))];
    const activeRowSet = new Set(activeRows);
    const inset = span.uWidth * 0.09;
    const u0 = span.u0 + inset;
    const u1 = span.u1 - inset;
    const dirRgb = hexToRgb(note.color);

    // 1. Vibrant Additive Sustain Tail(s) framed by thin solid outer rails
    if (zEnd > zNear + 0.025) {
      const uMid = (u0 + u1) * 0.5;
      const coreHalfU = Math.max(0.005, (u1 - u0) * 0.22);
      const railHalfU = coreHalfU * 1.32;
      const railRgb = isDark ? hexToRgb('#3e4a63') : hexToRgb('#64748b');

      for (const aRow of activeRows) {
        const activeH = rackMetrics.hForRowIndex(aRow);
        this._emitExtrudedPrismToBatch(
          this.batch,
          uMid - railHalfU,
          uMid - coreHalfU,
          zNear + 0.008,
          zEnd,
          activeH - 2.2,
          activeH + 2.2,
          railRgb,
          alpha * 0.65,
          layout,
          bgRgb,
        );
        this._emitExtrudedPrismToBatch(
          this.batch,
          uMid + coreHalfU,
          uMid + railHalfU,
          zNear + 0.008,
          zEnd,
          activeH - 2.2,
          activeH + 2.2,
          railRgb,
          alpha * 0.65,
          layout,
          bgRgb,
        );
        this._emitExtrudedPrismToBatch(
          this.additiveBatch,
          uMid - coreHalfU,
          uMid + coreHalfU,
          zNear + 0.008,
          zEnd,
          activeH - 3.2,
          activeH + 3.2,
          dirRgb,
          note.unscored ? alpha * 0.42 : alpha * 0.72,
          layout,
          bgRgb,
          true,
        );
      }
    }

    // 2. Camera-facing -0.25 rad tilted backing card & neutral charcoal side posts
    const topTiltZ = zNear + rackMetrics.zTiltForHeight(rackMetrics.frameTopH);
    const bottomTiltZ = zNear + rackMetrics.zTiltForHeight(rackMetrics.frameBottomH);
    const cardRgb = isDark ? [0.03, 0.048, 0.095] : [0.91, 0.94, 0.98];
    this._emitUprightQuad(
      u0,
      u1,
      bottomTiltZ + 0.004,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      cardRgb,
      alpha * 0.88,
      layout,
      bgRgb,
      topTiltZ + 0.004,
    );

    const postCharcoal = isDark ? hexToRgb('#2b303c') : hexToRgb('#64748b');
    const postRgb = isWaitingTarget ? dirRgb : postCharcoal;
    const postAlpha = isWaitingTarget ? alpha * 0.95 : alpha * 0.45;
    const bracketW = Math.max(0.004, (u1 - u0) * 0.075);
    const midH = (rackMetrics.frameBottomH + rackMetrics.frameTopH) * 0.5;
    const zFrame = zNear + rackMetrics.zTiltForHeight(midH);

    this._emitExtrudedPrismToBatch(
      this.batch,
      u0,
      u0 + bracketW,
      zFrame,
      Math.min(1.06, zFrame + 0.006),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postRgb,
      postAlpha,
      layout,
      bgRgb,
      isWaitingTarget,
    );
    this._emitExtrudedPrismToBatch(
      this.batch,
      u1 - bracketW,
      u1,
      zFrame,
      Math.min(1.06, zFrame + 0.006),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postRgb,
      postAlpha,
      layout,
      bgRgb,
      isWaitingTarget,
    );

    // 3. 2- or 3-rung stack (bottom-to-top: 0=inner, 1=home, 2=outer)
    const rungU0 = u0 + bracketW * 1.1;
    const rungU1 = u1 - bracketW * 1.1;

    for (let row = 0; row < rCount; row += 1) {
      const hCenter = rackMetrics.hForRowIndex(row);
      const zRow = zNear + rackMetrics.zTiltForHeight(hCenter);

      if (activeRowSet.has(row)) {
        // Active rung(s): 3x thicker, nudged forward in Z, unlit Push/Pull vibrant color
        this._emitExtrudedPrismToBatch(
          this.batch,
          rungU0,
          rungU1,
          zRow - 0.004,
          Math.min(1.06, zRow + 0.006),
          hCenter - rackMetrics.activeHalfH,
          hCenter + rackMetrics.activeHalfH,
          dirRgb,
          alpha,
          layout,
          bgRgb,
          true,
        );
      } else {
        this._emitUprightQuad(
          rungU0,
          rungU1,
          zRow + 0.002,
          hCenter - rackMetrics.inactiveHalfH,
          hCenter + rackMetrics.inactiveHalfH,
          postCharcoal,
          alpha * 0.45,
          layout,
          bgRgb,
          zRow + 0.002,
        );
      }
    }

    const topCenter = projectDeckPoint((u0 + u1) * 0.5, topTiltZ, rackMetrics.frameTopH + 2, layout);
    hudLabels.push({
      kind: 'concertina-hurdle',
      note,
      alpha,
      isWaitingTarget,
      center: topCenter,
    });
  }

  _emitStringsBottomGate({ config, rackMetrics, highlightedStringIds, layout, bgRgb, isDark }) {
    const legend = config.legend ?? [];
    const sCount = rackMetrics.stringCount;
    const gateRgb = isDark ? [0.025, 0.04, 0.085] : [0.85, 0.89, 0.94];
    const postRgb = isDark ? hexToRgb('#252c3d') : hexToRgb('#cbd5e1');
    const postTrimRgb = isDark ? hexToRgb('#3e4a63') : hexToRgb('#94a3b8');

    // Subtle upright frame backdrop & neutral slate posts at z = 0
    this._emitUprightQuad(0, 1, 0, rackMetrics.frameBottomH, rackMetrics.frameTopH, gateRgb, 0.08, layout, bgRgb);
    this._emitExtrudedPrism(
      -0.012,
      0,
      -0.004,
      0.004,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postRgb,
      0.95,
      layout,
      bgRgb,
    );
    this._emitExtrudedPrism(
      1,
      1.012,
      -0.004,
      0.004,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postRgb,
      0.95,
      layout,
      bgRgb,
    );
    this._emitExtrudedPrism(
      -0.003,
      0,
      -0.0045,
      0.0045,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postTrimRgb,
      0.98,
      layout,
      bgRgb,
    );
    this._emitExtrudedPrism(
      1,
      1.003,
      -0.0045,
      0.0045,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      postTrimRgb,
      0.98,
      layout,
      bgRgb,
    );

    for (let row = 0; row < sCount; row += 1) {
      const str = legend[sCount - 1 - row];
      if (!str) continue;
      const hCenter = rackMetrics.hForRow(row);
      const rawRgb = hexToRgb(str.color);
      const isLit = highlightedStringIds.has(str.id);
      const halfH = isLit ? rackMetrics.rowPitchH * 0.2 : rackMetrics.rowPitchH * 0.12;
      const alpha = isLit ? 0.95 : 0.25;

      this._emitExtrudedPrism(0, 1, -0.003, 0.003, hCenter - halfH, hCenter + halfH, rawRgb, alpha, layout, bgRgb);
    }
  }

  _emitStringsNoteBlock(
    note,
    { zNear, zEnd, alpha, isWaitingTarget, config, laneSpans, rackMetrics, layout, bgRgb, isDark, hudLabels },
  ) {
    const legend = config.legend ?? [];
    const sCount = Math.max(1, legend.length);
    let activeStrIdx = Number.isInteger(note.stringIndex)
      ? note.stringIndex
      : legend.findIndex((s) => s.id === note.stringId);
    if (activeStrIdx < 0 || activeStrIdx >= sCount) activeStrIdx = 0;
    const activeRow = sCount - 1 - activeStrIdx;

    let u0 = 0.008;
    let u1 = 0.992;
    if (!note.openNote) {
      const span = laneSpans[note.primaryLane];
      if (!span) return;
      const inset = span.uWidth * 0.08;
      u0 = span.u0 + inset;
      u1 = span.u1 - inset;
    }

    // Sustain ribbon trails behind the upright note block at the bowed string's height
    if (zEnd > zNear + 0.025) {
      const tailInset = note.openNote ? 0.04 : (u1 - u0) * 0.28;
      const tailAlpha = note.openNote ? alpha * 0.24 : alpha * 0.44;
      const activeRgb = hexToRgb(legend[activeStrIdx]?.color ?? note.color);
      const tailRgb = desaturateRgb(activeRgb, 0.85, isDark);
      const tailH = rackMetrics.hForRow(activeRow);
      this._emitExtrudedPrism(
        u0 + tailInset,
        u1 - tailInset,
        zNear + 0.008,
        zEnd,
        tailH - 2.0,
        tailH + 2.0,
        tailRgb,
        tailAlpha,
        layout,
        bgRgb,
      );
    }

    // Upright camera-facing dark backing card + side posts
    const cardRgb = isDark ? [0.03, 0.048, 0.095] : [0.91, 0.94, 0.98];
    this._emitUprightQuad(
      u0,
      u1,
      zNear + 0.005,
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      cardRgb,
      alpha * 0.9,
      layout,
      bgRgb,
    );

    const noteRgb = hexToRgb(note.color);
    const bracketW = note.openNote ? 0.009 : Math.max(0.004, (u1 - u0) * 0.055);
    const frameRgb = isWaitingTarget ? noteRgb : isDark ? hexToRgb('#3e4a63') : hexToRgb('#64748b');
    this._emitExtrudedPrism(
      u0,
      u0 + bracketW,
      zNear,
      Math.min(1.06, zNear + 0.007),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      frameRgb,
      alpha * 0.88,
      layout,
      bgRgb,
    );
    this._emitExtrudedPrism(
      u1 - bracketW,
      u1,
      zNear,
      Math.min(1.06, zNear + 0.007),
      rackMetrics.frameBottomH,
      rackMetrics.frameTopH,
      frameRgb,
      alpha * 0.88,
      layout,
      bgRgb,
    );

    const rowU0 = u0 + bracketW * 1.1;
    const rowU1 = u1 - bracketW * 1.1;

    for (let row = 0; row < sCount; row += 1) {
      const str = legend[sCount - 1 - row];
      const strRgb = hexToRgb(str?.color ?? note.color);
      const hCenter = rackMetrics.hForRow(row);

      if (row === activeRow) {
        // Active bowed string: 100% full-saturation 3D prism facing the camera
        this._emitExtrudedPrism(
          rowU0,
          rowU1,
          zNear - 0.001,
          Math.min(1.06, zNear + 0.007),
          hCenter - rackMetrics.activeHalfH,
          hCenter + rackMetrics.activeHalfH,
          strRgb,
          alpha,
          layout,
          bgRgb,
        );
      } else {
        // Inactive untouched string: single crisp taut muted wire so the active string pops cleanly
        const mutedRgb = desaturateRgb(strRgb, 0.18, isDark);
        this._emitUprightQuad(
          rowU0,
          rowU1,
          zNear + 0.002,
          hCenter - rackMetrics.inactiveHalfH,
          hCenter + rackMetrics.inactiveHalfH,
          mutedRgb,
          alpha * 0.52,
          layout,
          bgRgb,
        );
      }
    }

    const topCenter = projectDeckPoint((u0 + u1) * 0.5, zNear, rackMetrics.frameTopH + 2, layout);
    hudLabels.push({
      kind: 'strings-stack',
      note,
      alpha,
      isWaitingTarget,
      center: topCenter,
    });
  }

  _renderHudOverlay(ctx, state) {
    const {
      width,
      height,
      headerH,
      layout,
      rackMetrics,
      highlightedStringIds,
      highlightedConcertinaRows,
      highlightedManualRows,
      activeMidiKeys,
      activeDirection,
      upcomingAirCue,
      laneSpans,
      config,
      hudLabels,
      detectedPitch,
      gameSnapshot,
      palette,
      isDark,
    } = state;
    const isCondensedPiano = config.id === 'piano' && config.layoutMode === 'condensed';

    ctx.clearRect(0, 0, width, height);

    // Draw Strings / Concertina / Sax / Piano compact labels above or onto projected 3D note blocks
    for (const item of hudLabels) {
      const { center, note, alpha } = item;
      ctx.save();

      if (item.kind === 'concertina-chevron') {
        const scale = Math.max(0.55, center.scale);
        ctx.globalAlpha = 0.88 * Math.min(1, center.fog + 0.25);
        ctx.fillStyle = item.direction === 'pull' ? '#00b4ff' : '#ff6b2b';
        ctx.font = `900 ${Math.round(13 * scale)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(item.direction === 'pull' ? '<>' : '><', center.x, center.y);
        ctx.restore();
        continue;
      }

      if (item.kind === 'concertina-air') {
        const scale = Math.max(0.65, center.scale);
        const pillW = Math.round(64 * scale);
        const pillH = Math.round(18 * scale);
        roundRectPath(ctx, center.x - pillW / 2, center.y - pillH / 2, pillW, pillH, 9);
        ctx.fillStyle = '#f59e0b';
        ctx.fill();
        ctx.fillStyle = '#090d16';
        ctx.font = `900 ${Math.round(10 * scale)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('[AIR]', center.x, center.y + 0.5);
        ctx.restore();
        continue;
      }

      if (item.kind === 'concertina-hurdle') {
        const cScale = Math.max(0.62, center.scale);
        ctx.globalAlpha = note.unscored ? alpha * 0.85 : alpha;
        const badgeY = center.y - 10 * cScale;
        const label = note.badgeText;
        ctx.font = `800 ${Math.round(10.5 * cScale)}px system-ui, sans-serif`;
        const tw = ctx.measureText(label).width;
        const padX = Math.round(10 * cScale);
        const boxW = tw + padX * 2;
        const boxH = Math.round(17 * cScale);
        roundRectPath(ctx, center.x - boxW / 2, badgeY - boxH / 2, boxW, boxH, boxH / 2);
        ctx.fillStyle = isDark ? 'rgba(9, 13, 22, 0.92)' : 'rgba(255, 255, 255, 0.94)';
        ctx.fill();
        ctx.strokeStyle = note.color;
        ctx.lineWidth = note.unscored ? 1.2 : 1.8;
        ctx.stroke();

        ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, center.x, badgeY + 0.5);
        ctx.restore();
        continue;
      }

      const scale = Math.max(0.38, center.scale);
      ctx.globalAlpha = alpha;

      if (item.kind === 'strings-stack') {
        if (scale >= 0.44) {
          const badgeY = center.y - 9 * scale;
          const label = note.openNote
            ? `OPEN ${note.badgeText} · ${note.noteName}`
            : `${note.badgeText} · ${note.noteName}`;
          ctx.font = `800 ${Math.max(8, Math.round(10 * scale))}px system-ui, sans-serif`;
          const tw = ctx.measureText(label).width;
          const symR = Math.max(4, 5.2 * scale);
          const symX = center.x - tw / 2 - symR * 1.45;
          drawShapeSymbol(ctx, note.shape, symX, badgeY, symR, note.color, '#090d16');
          ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, center.x + symR * 0.7, badgeY);
        }
      } else if (item.kind === 'sax-open') {
        ctx.fillStyle = isDark ? '#f3e8ff' : '#3b0764';
        ctx.font = `800 ${Math.max(9, Math.round(12 * scale))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(note.badgeText, center.x, center.y);
      } else if (item.kind === 'saxophone') {
        const label = note.laneBadges?.[item.laneIdx] ?? item.span.label;
        ctx.fillStyle = '#090d16';
        ctx.font = `800 ${Math.max(8, Math.round(10 * scale))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(label, center.x, center.y);

        if (item.laneIdx === note.primaryLane && scale >= 0.55) {
          ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
          ctx.font = `800 ${Math.max(9, Math.round(11 * scale))}px system-ui, sans-serif`;
          ctx.fillText(note.badgeText, center.x, center.y - 16 * scale);
        }
      } else if (item.kind === 'piano-manual') {
        if (scale >= 0.42) {
          const badgeY = center.y - 9 * scale;
          const label = note.badgeText || note.noteName;
          ctx.font = `800 ${Math.max(8, Math.round(10 * scale))}px system-ui, sans-serif`;
          const tw = ctx.measureText(label).width;
          const symR = Math.max(4, 5.2 * scale);
          const symX = center.x - tw / 2 - symR * 1.45;
          drawShapeSymbol(ctx, note.shape, symX, badgeY, symR, note.color, '#090d16');
          ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, center.x + symR * 0.7, badgeY);
        }
      } else if (item.kind === 'piano' && scale >= 0.5) {
        ctx.fillStyle = '#090d16';
        ctx.font = `800 ${Math.max(8, Math.round(10 * scale))}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = note.secondaryBadge
          ? `${note.noteName}·${note.secondaryBadge}`
          : note.fingerHint
            ? `${note.noteName}·F${note.fingerHint}`
            : note.noteName;
        ctx.fillText(label, center.x, center.y);
      }

      ctx.restore();
    }

    // Receptor / Piano keybed / Bottom Strings labels
    if (isCondensedPiano) {
      for (const q of this.pianoHitQuads) {
        if (q.isBlack) continue;
        if (q.span.isC || q.pressed) {
          ctx.fillStyle = q.pressed ? '#090d16' : '#334155';
          ctx.font = '700 9px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(q.span.label || q.span.sublabel, q.center.x, q.center.y + 8);
        }
      }
      const badgeBg = isDark ? 'rgba(9, 13, 22, 0.94)' : 'rgba(255, 255, 255, 0.94)';
      for (let rowIdx = 0; rowIdx < 2; rowIdx += 1) {
        const man = config.manuals?.[rowIdx];
        const hMan = rackMetrics.hForRowIndex(rowIdx);
        const leftPt = projectDeckPoint(0, 0, hMan, layout);
        const isLit = highlightedManualRows?.has(rowIdx);
        const leftBoxX = Math.max(4, leftPt.x - 10);
        roundRectPath(ctx, leftBoxX, leftPt.y - 8, 42, 16, 8);
        ctx.fillStyle = badgeBg;
        ctx.fill();
        ctx.strokeStyle = man?.color ?? (rowIdx === 0 ? '#34d399' : '#38bdf8');
        ctx.lineWidth = isLit ? 2 : 1.4;
        ctx.stroke();
        ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.font = '800 9.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${man?.symbol ?? ''} ${man?.shortLabel ?? ''}`.trim(), leftBoxX + 21, leftPt.y + 0.5);
      }
    } else if (config.id === 'piano') {
      for (const q of this.pianoHitQuads) {
        if (q.isBlack) continue;
        if (q.span.isC || q.pressed) {
          ctx.fillStyle = q.pressed ? '#090d16' : '#334155';
          ctx.font = '700 10px system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(q.span.sublabel, q.center.x, q.center.y + 8);
        }
      }
    } else if (config.id === 'strings') {
      const legend = config.legend ?? [];
      const sCount = Math.max(1, legend.length);
      for (let row = 0; row < sCount; row += 1) {
        const str = legend[sCount - 1 - row];
        if (!str) continue;
        const hStr = rackMetrics.hForRow(row);
        const leftPt = projectDeckPoint(0, 0, hStr, layout);
        const rightPt = projectDeckPoint(1, 0, hStr, layout);
        const isLit = highlightedStringIds.has(str.id);
        const badgeBg = isDark ? 'rgba(9, 13, 22, 0.94)' : 'rgba(255, 255, 255, 0.94)';

        ctx.save();
        ctx.globalAlpha = 1;

        // Left shape + letter badge kept at 100% brightness with sharp silhouette icon
        const leftBoxX = Math.max(4, leftPt.x - 10);
        roundRectPath(ctx, leftBoxX, leftPt.y - 8, 36, 16, 8);
        ctx.fillStyle = badgeBg;
        ctx.fill();
        ctx.strokeStyle = str.color;
        ctx.lineWidth = isLit ? 2 : 1.4;
        ctx.stroke();

        drawShapeSymbol(ctx, str.shape, leftBoxX + 10, leftPt.y, 5.0, str.color, '#090d16');
        ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.font = '800 10px system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(str.badge, leftBoxX + 19, leftPt.y + 0.5);

        // Right letter badge kept at 100% brightness
        const rightBoxX = Math.min(width - 26, rightPt.x - 12);
        roundRectPath(ctx, rightBoxX, rightPt.y - 7.5, 21, 15, 7.5);
        ctx.fillStyle = badgeBg;
        ctx.fill();
        ctx.strokeStyle = str.color;
        ctx.lineWidth = isLit ? 2 : 1.4;
        ctx.stroke();

        ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.font = '800 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(str.badge, rightBoxX + 10.5, rightPt.y + 0.5);
        ctx.restore();
      }

      // Finger lane labels cleanly tucked below hitY
      for (const s of laneSpans) {
        const pt = projectDeckPoint(s.uCenter, -0.014, 0, layout);
        const labelY = Math.min(height - 11, pt.y + 12);
        ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.label, pt.x, labelY);
      }
    } else if (config.id === 'concertina') {
      const rows = config.rows ?? [];
      const rCount = rows.length;
      const badgeBg = isDark ? 'rgba(9, 13, 22, 0.94)' : 'rgba(255, 255, 255, 0.94)';
      for (let rowIdx = 0; rowIdx < rCount; rowIdx += 1) {
        const rowDef = rows[rowIdx];
        const hRow = rackMetrics.hForRowIndex(rowIdx);
        const leftPt = projectDeckPoint(0, 0, hRow, layout);
        const rightPt = projectDeckPoint(1, 0, hRow, layout);
        const leftLit = highlightedConcertinaRows?.has(`lh:${rowIdx}`);
        const rightLit = highlightedConcertinaRows?.has(`rh:${rowIdx}`);

        const leftBoxX = Math.max(4, leftPt.x - 10);
        roundRectPath(ctx, leftBoxX, leftPt.y - 7.5, 42, 15, 7.5);
        ctx.fillStyle = badgeBg;
        ctx.fill();
        ctx.strokeStyle = leftLit ? '#f8fafc' : '#475569';
        ctx.lineWidth = leftLit ? 1.8 : 1.2;
        ctx.stroke();

        ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
        ctx.font = '800 9.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(rowDef.shortLabel, leftBoxX + 21, leftPt.y + 0.5);

        const rightBoxX = Math.min(width - 46, rightPt.x - 32);
        roundRectPath(ctx, rightBoxX, rightPt.y - 7.5, 42, 15, 7.5);
        ctx.fillStyle = badgeBg;
        ctx.fill();
        ctx.strokeStyle = rightLit ? '#f8fafc' : '#475569';
        ctx.lineWidth = rightLit ? 1.8 : 1.2;
        ctx.stroke();

        ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
        ctx.fillText(rowDef.shortLabel, rightBoxX + 21, rightPt.y + 0.5);
      }

      // Perspective-aligned foreground column headers below the bottom gate
      for (const s of laneSpans) {
        const pt = projectDeckPoint(s.uCenter, -0.014, 0, layout);
        const labelY = Math.min(height - 20, pt.y + 12);
        ctx.fillStyle = s.isReach ? palette.muted : isDark ? '#e2e8f0' : '#0f172a';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.label, pt.x, labelY);
        if (s.sublabel) {
          ctx.fillStyle = palette.muted;
          ctx.font = '600 8.5px system-ui, sans-serif';
          ctx.fillText(s.sublabel, pt.x, Math.min(height - 8, labelY + 11));
        }
      }
    } else {
      for (const s of laneSpans) {
        const pt = projectDeckPoint(s.uCenter, -0.032, 7, layout);
        ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.label, pt.x, pt.y);
      }

      // Intonation Gauge below the Saxophone 3D receptors
      const plotX = 16;
      const plotW = width - 32;
      const gaugeY = height - 42;
      let readout = 'Laid-Down Key Stack: Left Hand (OCT..L-PK) | Right Hand (R1..R-PK)';
      if (detectedPitch) {
        const writtenOffset = config.transposition?.writtenOffset ?? 9;
        const writtenName = midiToSaxNoteName(detectedPitch.nearestMidi + writtenOffset);
        const sign = detectedPitch.centsOff > 0 ? '+' : '';
        readout = `Mic: Written ${writtenName} (Concert ${detectedPitch.noteName} · ${sign}${detectedPitch.centsOff}¢)`;
      }
      drawIntonationGauge(ctx, plotX, plotW, gaugeY, detectedPitch, readout, isDark);
    }

    // Header bar: Strings hosts top Intonation Gauge; Concertina hosts top Bellows/AIR/Mic HUD; Sax/Piano keeps lane header
    const plotX = 16;
    const plotW = width - 32;
    if (config.id === 'strings') {
      ctx.save();
      ctx.fillStyle = palette.headerBg;
      ctx.fillRect(0, 0, width, headerH);
      const gaugePlotW = Math.max(220, width - 140);
      const gaugePlotX = (width - gaugePlotW) / 2;
      let readout = 'Strings: Play the solid colored string when its block reaches that string';
      if (detectedPitch) {
        const sign = detectedPitch.centsOff > 0 ? '+' : '';
        readout = `Detected: ${detectedPitch.noteName} (${sign}${detectedPitch.centsOff}¢ · ${Math.round(detectedPitch.frequencyHz)} Hz)`;
      }
      drawIntonationGauge(ctx, gaugePlotX, gaugePlotW, 17, detectedPitch, readout, isDark);
      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotX, headerH);
      ctx.lineTo(plotX + plotW, headerH);
      ctx.stroke();
      ctx.restore();
    } else if (config.id === 'concertina') {
      drawConcertinaHeaderHud(ctx, {
        width,
        headerH,
        direction: activeDirection,
        upcomingAirCue,
        detectedPitch,
        palette,
        isDark,
      });
    } else if (isCondensedPiano) {
      const headerGeoms = computeLaneGeometries(config, plotX, plotW);
      drawPianoManualHeaderHud(ctx, {
        width,
        headerH,
        config,
        laneGeoms: headerGeoms,
        activeMidiKeys,
        palette,
        isDark,
      });
    } else {
      const headerGeoms = computeLaneGeometries(config, plotX, plotW);
      drawHeaderBar(ctx, width, config, headerGeoms, plotX, plotW, headerH, palette, isDark);
    }

    // Center Wait-Mode or Judgment prompt banner
    if (gameSnapshot?.isWaiting && gameSnapshot.waitNotes?.length > 0) {
      const target = gameSnapshot.waitNotes[0];
      const msg =
        config.id === 'saxophone'
          ? `HOLD: ${target.badgeText} (Concert ${target.concertName})`
          : config.id === 'concertina'
            ? target.waitPrompt || `${String(target.direction || 'push').toUpperCase()} • ${target.badgeText}`
            : target.waitPrompt || `PLAY: ${target.noteName} (${target.secondaryBadge || target.badgeText})`;
      drawCenterPill(ctx, width / 2, headerH + 26, msg, target.color || '#f59e0b', '#090d16');
    } else if (gameSnapshot?.lastJudgment && gameSnapshot.songTime - gameSnapshot.lastJudgment.time < 0.75) {
      const j = gameSnapshot.lastJudgment;
      const bg = j.type === 'perfect' ? '#10b981' : j.type === 'good' ? '#38bdf8' : '#ef4444';
      const fg = j.type === 'miss' ? '#ffffff' : '#0f172a';
      drawCenterPill(ctx, width / 2, headerH + 26, `${j.label}${j.noteName ? ` · ${j.noteName}` : ''}`, bg, fg);
    }

    // Subtle 3D mode pill indicator in top-right below header
    ctx.save();
    roundRectPath(ctx, width - 74, headerH + 10, 58, 22, 11);
    ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.75)' : 'rgba(255, 255, 255, 0.8)';
    ctx.fill();
    ctx.strokeStyle = palette.divider;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = palette.muted;
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('3D GPU', width - 45, headerH + 21);
    ctx.restore();
  }
}
