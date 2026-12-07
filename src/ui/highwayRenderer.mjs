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

export class Highway2DRenderer extends BaseHighwayRenderer {
  constructor(canvasOrOptions = null) {
    const isCanvasArg = canvasOrOptions && typeof canvasOrOptions.getContext === 'function';
    super(isCanvasArg ? {} : (canvasOrOptions ?? {}));
    this.canvas = isCanvasArg ? canvasOrOptions : (canvasOrOptions?.canvas ?? null);
    this.ctx = this.canvas ? this.canvas.getContext('2d') : null;
    this.ownsCanvas = false;
    this.pianoHitZones = [];
  }

  get mode() {
    return '2d';
  }

  mount(containerEl) {
    super.mount(containerEl);
    if (!containerEl) return this;

    if (!this.canvas) {
      const existing = containerEl.querySelector?.('#highway-canvas');
      if (existing) {
        this.canvas = existing;
      } else if (typeof document !== 'undefined') {
        this.canvas = document.createElement('canvas');
        this.canvas.id = 'highway-canvas';
        this.canvas.setAttribute('aria-label', 'Scrolling instrument fingering highway');
        containerEl.appendChild(this.canvas);
        this.ownsCanvas = true;
      }
    } else if (!this.canvas.parentElement && containerEl.appendChild) {
      containerEl.appendChild(this.canvas);
    }

    if (this.canvas) {
      this.canvas.hidden = false;
      this.ctx = this.canvas.getContext('2d');
    }
    return this;
  }

  unmount() {
    this.pianoHitZones = [];
    if (this.canvas) {
      if (this.ownsCanvas && this.canvas.parentElement) {
        this.canvas.parentElement.removeChild(this.canvas);
      } else {
        this.canvas.hidden = true;
      }
    }
    super.unmount();
  }

  dispose() {
    this.unmount();
    if (this.ownsCanvas) {
      this.canvas = null;
      this.ctx = null;
    }
  }

  _syncCanvasSize() {
    if (!this.canvas || !this.ctx) {
      return { width: 800, height: 560 };
    }
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(320, Math.floor(rect.width));
    const height = Math.max(220, Math.floor(rect.height));

    if (this.canvas.width !== Math.floor(width * dpr) || this.canvas.height !== Math.floor(height * dpr)) {
      this.canvas.width = Math.floor(width * dpr);
      this.canvas.height = Math.floor(height * dpr);
    }
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.lastWidth = width;
    this.lastHeight = height;
    return { width, height };
  }

  /**
   * Hit-test pointer coordinates against the Piano keyboard along the hit-bar.
   * Checks black keys first (on top), then white keys.
   */
  hitTestPianoKey(clientX, clientY) {
    if (!this.canvas) return null;
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;

    for (let i = this.pianoHitZones.length - 1; i >= 0; i -= 1) {
      const zone = this.pianoHitZones[i];
      if (!zone.isBlack) continue;
      if (x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h) {
        return zone.midi;
      }
    }
    for (let i = 0; i < this.pianoHitZones.length; i += 1) {
      const zone = this.pianoHitZones[i];
      if (zone.isBlack) continue;
      if (x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h) {
        return zone.midi;
      }
    }
    return null;
  }

  render({ config, notes, songTime, bpm, activeMidiKeys, activeMidiByHand, detectedPitch, gameSnapshot, hitEffects }) {
    if (!this.canvas || !this.ctx) return;
    const { width, height } = this._syncCanvasSize();
    const ctx = this.ctx;
    const isDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
    const palette = getStagePalette(isDark);

    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, width, height);

    const padX = 16;
    const isConcertina = config.id === 'concertina';
    const isCondensedPiano = config.id === 'piano' && config.layoutMode === 'condensed';
    const headerH = isConcertina || isCondensedPiano ? 56 : 54;
    const footerH = config.id === 'piano' ? 114 : config.id === 'saxophone' ? 112 : isConcertina ? 88 : 92;
    const plotX = padX;
    const plotW = width - padX * 2;
    const hitY = height - footerH;
    const trackH = hitY - headerH;
    const pxPerSec = trackH / this.lookaheadSec;

    const laneGeoms = computeLaneGeometries(config, plotX, plotW);

    // 1. Draw lane backgrounds
    for (let i = 0; i < laneGeoms.length; i += 1) {
      const g = laneGeoms[i];
      if (config.id === 'piano' && g.isAccidental) continue;
      ctx.fillStyle =
        isConcertina && g.isReach
          ? isDark
            ? '#0a101d'
            : '#dde4f0'
          : g.isAccidental
            ? palette.laneAccidental
            : i % 2 === 0
              ? palette.laneEven
              : palette.laneOdd;
      ctx.fillRect(g.x, headerH, g.w, trackH);

      ctx.strokeStyle = palette.divider;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(g.x, headerH);
      ctx.lineTo(g.x, hitY);
      ctx.stroke();
    }

    // Shared neutral slate outer side rails (#252c3d with #3e4a63 edge trim)
    ctx.fillStyle = isDark ? '#252c3d' : '#cbd5e1';
    ctx.fillRect(plotX - 7, headerH, 7, trackH);
    ctx.fillRect(plotX + plotW, headerH, 7, trackH);
    ctx.fillStyle = isDark ? '#3e4a63' : '#94a3b8';
    ctx.fillRect(plotX - 2, headerH, 2, trackH);
    ctx.fillRect(plotX + plotW, headerH, 2, trackH);

    // Piano black-key lane guide stripes
    if (config.id === 'piano') {
      for (const g of laneGeoms) {
        if (!g.isAccidental) continue;
        ctx.fillStyle = isDark ? 'rgba(15, 23, 42, 0.55)' : 'rgba(15, 23, 42, 0.06)';
        ctx.fillRect(g.x, headerH, g.w, trackH);
      }
    }

    // Saxophone neutral slate LH / RH divider
    if (config.id === 'saxophone' && laneGeoms.length >= 7) {
      const splitX = (laneGeoms[5].x + laneGeoms[5].w + laneGeoms[6].x) / 2;
      ctx.fillStyle = isDark ? 'rgba(37, 44, 61, 0.55)' : 'rgba(148, 163, 184, 0.18)';
      ctx.fillRect(splitX - 6, headerH, 12, trackH);
      ctx.strokeStyle = isDark ? '#3e4a63' : palette.hitLine;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(splitX, headerH);
      ctx.lineTo(splitX, hitY);
      ctx.stroke();
    }

    // Concertina dark Center Bellows Channel + floor bellows zones & [AIR] cues
    if (isConcertina && laneGeoms.length >= 10) {
      this._drawConcertinaZonesAndAir(ctx, config, laneGeoms, {
        plotX,
        plotW,
        headerH,
        hitY,
        trackH,
        songTime,
        pxPerSec,
        isDark,
      });
    }

    // 2. Beat & Measure grid lines
    const secPerBeat = 60 / Math.max(30, bpm || 120);
    const minBeat = Math.floor((songTime - 0.5) / secPerBeat);
    const maxBeat = Math.ceil((songTime + this.lookaheadSec + 0.5) / secPerBeat);

    for (let b = minBeat; b <= maxBeat; b += 1) {
      const beatTime = b * secPerBeat;
      const y = hitY - (beatTime - songTime) * pxPerSec;
      if (y < headerH || y > hitY) continue;
      const isMeasure = b % 4 === 0;
      ctx.strokeStyle = isMeasure ? palette.measureLine : palette.beatLine;
      ctx.lineWidth = isMeasure ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
      ctx.stroke();
    }

    // 3. Draw falling notes clipped to highway area
    ctx.save();
    ctx.beginPath();
    ctx.rect(plotX, headerH, plotW, trackH + 14);
    ctx.clip();

    const waitSet = new Set((gameSnapshot?.waitNotes ?? []).map((n) => n.id));
    const maxVisibleTime = songTime + this.lookaheadSec + 0.3;
    const minVisibleTime = songTime - 0.6;
    const concertinaGroupSiblings = new Map();
    if (isConcertina) {
      for (const n of notes) {
        if (!n.chordGroupId || n.endTime < minVisibleTime || n.startTime > maxVisibleTime) continue;
        let arr = concertinaGroupSiblings.get(n.chordGroupId);
        if (!arr) {
          arr = [];
          concertinaGroupSiblings.set(n.chordGroupId, arr);
        }
        arr.push(n);
      }
    }

    for (let i = 0; i < notes.length; i += 1) {
      const note = notes[i];
      if (note.endTime < minVisibleTime) continue;
      if (note.startTime > maxVisibleTime) break;

      const yBottom = hitY - (note.startTime - songTime) * pxPerSec;
      const sustainPx = Math.max(24, note.duration * pxPerSec);
      const yTop = yBottom - sustainPx;
      const isWaitingTarget = waitSet.has(note.id);
      const baseAlpha = note.status === 'miss' ? 0.3 : note.status === 'perfect' || note.status === 'good' ? 0.48 : 1;
      const alpha = note.unscored ? baseAlpha * 0.8 : baseAlpha;

      ctx.save();
      ctx.globalAlpha = alpha;

      if (config.id === 'strings') {
        this._drawStringsNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isDark);
      } else if (config.id === 'saxophone') {
        this._drawSaxNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isDark);
      } else if (isConcertina) {
        if (note.mergedIntoColumnCard) {
          ctx.restore();
          continue;
        }
        const siblings =
          !note.unscored && note.chordGroupId ? (concertinaGroupSiblings.get(note.chordGroupId) ?? []) : [];
        this._drawConcertinaNote(ctx, note, siblings, config, laneGeoms, yTop, yBottom, isWaitingTarget, isDark);
      } else {
        this._drawPianoNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isCondensedPiano);
      }

      ctx.restore();
    }

    ctx.restore();

    // 4. Hit-line & active key/finger illumination
    if (isConcertina && laneGeoms.length >= 10) {
      ctx.strokeStyle = isDark ? '#3e4a63' : '#64748b';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(laneGeoms[0].x, hitY);
      ctx.lineTo(laneGeoms[4].x + laneGeoms[4].w, hitY);
      ctx.moveTo(laneGeoms[5].x, hitY);
      ctx.lineTo(laneGeoms[9].x + laneGeoms[9].w, hitY);
      ctx.stroke();
    } else {
      ctx.strokeStyle = gameSnapshot?.isWaiting ? palette.waitGlow : palette.hitLine;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(plotX, hitY);
      ctx.lineTo(plotX + plotW, hitY);
      ctx.stroke();
    }

    const liveMidiSet = new Set(activeMidiKeys ?? []);
    if (detectedPitch && detectedPitch.confidence >= 0.6) {
      liveMidiSet.add(detectedPitch.nearestMidi);
    }

    // 5. Render instrument-specific Hit Bar / Footer
    if (config.id === 'piano') {
      this._drawPianoFooter(ctx, config, laneGeoms, hitY, footerH, liveMidiSet, activeMidiByHand, isDark);
    } else if (config.id === 'strings') {
      this.pianoHitZones = [];
      this._drawStringsFooter(ctx, laneGeoms, plotX, plotW, hitY, footerH, detectedPitch, gameSnapshot, isDark);
    } else if (isConcertina) {
      this.pianoHitZones = [];
      this._drawConcertinaFooter(
        ctx,
        config,
        laneGeoms,
        notes,
        songTime,
        plotX,
        plotW,
        hitY,
        footerH,
        detectedPitch,
        gameSnapshot,
        isDark,
      );
    } else {
      this.pianoHitZones = [];
      this._drawSaxFooter(ctx, config, laneGeoms, plotX, plotW, hitY, footerH, detectedPitch, gameSnapshot, isDark);
    }

    // 6. Header lane labels / Concertina top Bellows+Mic HUD
    if (isConcertina) {
      const activeDirection =
        gameSnapshot?.waitNotes?.[0]?.direction ??
        notes.find((n) => !n.unscored && n.endTime >= songTime - 0.08 && n.startTime <= songTime + 0.65)?.direction ??
        null;
      const upcomingAirCue =
        (config.airCues ?? []).find((cue) => cue.timeSec >= songTime - 0.1 && cue.timeSec <= songTime + 2.6) ?? null;
      drawConcertinaHeaderHud(ctx, {
        width: this.lastWidth,
        headerH,
        direction: activeDirection,
        upcomingAirCue,
        detectedPitch,
        palette,
        isDark,
      });
    } else if (isCondensedPiano) {
      drawPianoManualHeaderHud(ctx, {
        width: this.lastWidth,
        headerH,
        config,
        laneGeoms,
        activeMidiKeys: liveMidiSet,
        palette,
        isDark,
      });
    } else {
      drawHeaderBar(ctx, this.lastWidth, config, laneGeoms, plotX, plotW, headerH, palette, isDark);
    }

    // 7. Hit burst animations
    for (const eff of hitEffects ?? []) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, eff.life);
      ctx.fillStyle = eff.color;
      ctx.strokeStyle = eff.openNote && config.id === 'strings' ? eff.color : '#ffffff';
      ctx.lineWidth = 2.5;
      if (eff.openNote && config.id === 'strings') {
        const expand = (1 - eff.life) * 8;
        roundRectPath(
          ctx,
          plotX + 4 - expand * 0.4,
          hitY - 12 - expand * 0.5,
          plotW - 8 + expand * 0.8,
          24 + expand,
          10,
        );
        ctx.stroke();
        ctx.restore();
        continue;
      }
      const targets = eff.openNote ? [5] : (eff.laneIndices ?? []);
      for (const laneIdx of targets) {
        const g = laneGeoms[laneIdx];
        if (!g) continue;
        const cx = g.x + g.w / 2;
        const r = 16 + (1 - eff.life) * 20;
        ctx.beginPath();
        ctx.arc(cx, hitY, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 8. Center Wait-Mode or Judgment prompt banner
    if (gameSnapshot?.isWaiting && gameSnapshot.waitNotes?.length > 0) {
      const target = gameSnapshot.waitNotes[0];
      const msg =
        config.id === 'saxophone'
          ? `HOLD: ${target.badgeText} (Concert ${target.concertName})`
          : isConcertina
            ? target.waitPrompt || `${String(target.direction || 'push').toUpperCase()} • ${target.badgeText}`
            : target.waitPrompt || `PLAY: ${target.noteName} (${target.secondaryBadge || target.badgeText})`;
      drawCenterPill(ctx, width / 2, headerH + 26, msg, target.color || '#f59e0b', '#090d16');
    } else if (gameSnapshot?.lastJudgment && gameSnapshot.songTime - gameSnapshot.lastJudgment.time < 0.75) {
      const j = gameSnapshot.lastJudgment;
      const bg = j.type === 'perfect' ? '#10b981' : j.type === 'good' ? '#38bdf8' : '#ef4444';
      const fg = j.type === 'miss' ? '#ffffff' : '#0f172a';
      drawCenterPill(ctx, width / 2, headerH + 26, `${j.label}${j.noteName ? ` · ${j.noteName}` : ''}`, bg, fg);
    }
  }

  _drawStringsNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isDark) {
    if (note.openNote) {
      const firstLane = laneGeoms[0];
      const lastLane = laneGeoms[laneGeoms.length - 1];
      if (!firstLane || !lastLane) return;
      const barX = firstLane.x + 4;
      const barW = lastLane.x + lastLane.w - firstLane.x - 8;
      const headH = 24;
      const headY = yBottom - headH;

      if (yBottom - yTop > headH + 8) {
        ctx.save();
        ctx.globalAlpha *= 0.22;
        ctx.fillStyle = note.color;
        roundRectPath(ctx, barX + 10, yTop, Math.max(20, barW - 20), yBottom - yTop - headH / 2, 6);
        ctx.fill();
        ctx.restore();
      }

      ctx.save();
      ctx.globalAlpha *= isWaitingTarget ? 0.36 : 0.24;
      ctx.fillStyle = note.color;
      roundRectPath(ctx, barX, headY, barW, headH, 10);
      ctx.fill();
      ctx.restore();

      roundRectPath(ctx, barX, headY, barW, headH, 10);
      ctx.strokeStyle = note.color;
      ctx.lineWidth = isWaitingTarget ? 3 : 2.2;
      ctx.stroke();

      const labelText = `OPEN ${note.badgeText} · ${note.noteName}`;
      ctx.font = '800 12px system-ui, -apple-system, sans-serif';
      const tw = ctx.measureText(labelText).width;
      const iconX = barX + barW / 2 - tw / 2 - 14;
      drawShapeSymbol(ctx, note.shape, iconX, headY + headH / 2, 7.5, note.color, '#090d16');

      ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(labelText, barX + barW / 2 + 8, headY + headH / 2);
      return;
    }

    const lane = laneGeoms[note.primaryLane];
    if (!lane) return;
    const cx = lane.x + lane.w / 2;
    const tailW = Math.min(20, lane.w * 0.34);

    if (yBottom - yTop > 28) {
      roundRectPath(ctx, cx - tailW / 2, yTop, tailW, yBottom - yTop - 10, 6);
      ctx.fillStyle = note.color;
      ctx.globalAlpha *= 0.45;
      ctx.fill();
      ctx.globalAlpha /= 0.45;
    }

    const radius = Math.min(20, lane.w * 0.34);
    const stroke = isWaitingTarget ? '#f8fafc' : '#0f172a';
    drawShapeSymbol(ctx, note.shape, cx, yBottom - 14, radius, note.color, stroke);

    if (isWaitingTarget) {
      ctx.strokeStyle = note.color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.arc(cx, yBottom - 14, radius + 5, 0, Math.PI * 2);
      ctx.stroke();
    }

    ctx.fillStyle = '#090d16';
    ctx.font = '800 12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(note.badgeText, cx, yBottom - 13);

    ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
    ctx.font = '700 10px system-ui, -apple-system, sans-serif';
    ctx.fillText(note.noteName, cx, yBottom - radius - 22);
  }

  _drawSaxNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isDark) {
    const headH = 24;
    const headY = yBottom - headH;

    if (note.openNote) {
      const l1 = laneGeoms[2];
      const r3 = laneGeoms[8];
      const barX = l1.x + 4;
      const barW = r3.x + r3.w - l1.x - 8;
      roundRectPath(ctx, barX, headY, barW, headH, 10);
      ctx.fillStyle = isDark ? 'rgba(168, 85, 247, 0.24)' : 'rgba(168, 85, 247, 0.16)';
      ctx.fill();
      ctx.strokeStyle = isWaitingTarget ? '#fbbf24' : '#a855f7';
      ctx.lineWidth = 2.5;
      ctx.stroke();

      ctx.fillStyle = isDark ? '#f3e8ff' : '#581c87';
      ctx.font = '800 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(note.badgeText, barX + barW / 2, headY + headH / 2);
      return;
    }

    const activeLanes = note.laneIndices ?? [];
    if (activeLanes.length === 0) return;

    const firstG = laneGeoms[activeLanes[0]];
    const lastG = laneGeoms[activeLanes[activeLanes.length - 1]];
    if (firstG && lastG && activeLanes.length > 1) {
      const tieX1 = firstG.x + firstG.w / 2;
      const tieX2 = lastG.x + lastG.w / 2;
      ctx.strokeStyle = isWaitingTarget ? '#fbbf24' : note.color;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(tieX1, headY + headH / 2);
      ctx.lineTo(tieX2, headY + headH / 2);
      ctx.stroke();
    }

    for (const laneIdx of activeLanes) {
      const g = laneGeoms[laneIdx];
      if (!g) continue;
      const pillW = Math.min(g.w - 8, 42);
      const pillX = g.x + (g.w - pillW) / 2;

      if (yBottom - yTop > headH + 6) {
        roundRectPath(ctx, g.x + g.w / 2 - 5, yTop, 10, yBottom - yTop - headH / 2, 4);
        ctx.fillStyle = note.color;
        ctx.globalAlpha *= 0.35;
        ctx.fill();
        ctx.globalAlpha /= 0.35;
      }

      roundRectPath(ctx, pillX, headY, pillW, headH, 8);
      ctx.fillStyle = g.isAccidental ? '#f59e0b' : note.color;
      ctx.fill();
      ctx.strokeStyle = isWaitingTarget ? '#fef08a' : '#0f172a';
      ctx.lineWidth = isWaitingTarget ? 2.5 : 1.5;
      ctx.stroke();

      const label = note.laneBadges?.[laneIdx] ?? g.label;
      ctx.fillStyle = '#090d16';
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, pillX + pillW / 2, headY + headH / 2);
    }

    const centerX = (firstG.x + firstG.w / 2 + lastG.x + lastG.w / 2) / 2;
    ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
    ctx.font = '800 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(note.badgeText, centerX, headY - 9);
  }

  _drawPianoNote(ctx, note, laneGeoms, yTop, yBottom, isWaitingTarget, isCondensedPiano = false) {
    const lane = laneGeoms[note.primaryLane];
    if (!lane) return;
    const pad = lane.isAccidental ? 1 : 2;
    let bx = lane.x + pad;
    let bw = Math.max(8, lane.w - pad * 2);
    if (note.subLaneSlot === 'lh_half') {
      bx = lane.x + 1;
      bw = Math.max(7, lane.w * 0.5 - 1.5);
    } else if (note.subLaneSlot === 'rh_half') {
      bx = lane.x + lane.w * 0.5 + 0.5;
      bw = Math.max(7, lane.w * 0.5 - 1.5);
    }
    const bh = Math.max(22, yBottom - yTop);

    roundRectPath(ctx, bx, yBottom - bh, bw, bh, 6);
    ctx.fillStyle = note.color;
    ctx.fill();
    ctx.strokeStyle = isWaitingTarget ? '#fbbf24' : '#0f172a';
    ctx.lineWidth = isWaitingTarget ? 2.5 : 1.2;
    ctx.stroke();

    if (isCondensedPiano) {
      const shapeY = bh >= 34 ? yBottom - 26 : yBottom - bh * 0.5;
      if (bw >= 12) {
        drawShapeSymbol(ctx, note.shape, bx + bw / 2, shapeY, Math.min(5, bw * 0.28), '#090d16', '#f8fafc');
      }
      if (bw >= 18) {
        ctx.fillStyle = '#090d16';
        ctx.font = '800 9.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(note.badgeText || note.noteName, bx + bw / 2, yBottom - 10);
      }
      return;
    }

    if (bw >= 18) {
      ctx.fillStyle = '#090d16';
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(note.noteName, bx + bw / 2, yBottom - 11);
      if (bh >= 36 && (note.secondaryBadge || note.fingerHint)) {
        ctx.fillText(note.secondaryBadge || `F${note.fingerHint}`, bx + bw / 2, yBottom - 24);
      }
    }
  }

  _drawStringsFooter(ctx, laneGeoms, plotX, plotW, hitY, _footerH, detectedPitch, gameSnapshot, isDark) {
    const targetNotes = gameSnapshot?.waitNotes ?? [];
    const targetLaneColors = new Map();
    let openTargetColor = null;
    for (const n of targetNotes) {
      if (n.openNote) {
        openTargetColor = n.color;
      } else if (n.primaryLane >= 0) {
        targetLaneColors.set(n.primaryLane, n.color);
      }
    }

    if (openTargetColor) {
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = openTargetColor;
      roundRectPath(ctx, plotX + 4, hitY + 4, plotW - 8, 34, 10);
      ctx.fill();
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = openTargetColor;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    }

    for (const g of laneGeoms) {
      const cx = g.x + g.w / 2;
      const targetColor = targetLaneColors.get(g.index) ?? null;
      if (targetColor) {
        ctx.save();
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = targetColor;
        roundRectPath(ctx, g.x + 4, hitY + 6, g.w - 8, 30, 8);
        ctx.fill();
        ctx.restore();
      } else {
        ctx.fillStyle = isDark ? 'rgba(30, 41, 59, 0.9)' : '#e2e8f0';
        roundRectPath(ctx, g.x + 4, hitY + 6, g.w - 8, 30, 8);
        ctx.fill();
      }
      ctx.strokeStyle = targetColor ?? (isDark ? '#334155' : '#94a3b8');
      ctx.lineWidth = targetColor ? 2 : 1.5;
      ctx.stroke();

      ctx.fillStyle = isDark ? '#e2e8f0' : '#0f172a';
      ctx.font = '700 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.label, cx, hitY + 21);
    }

    const gaugeY = hitY + 58;
    const readoutText = detectedPitch
      ? `Detected: ${detectedPitch.noteName} (${detectedPitch.centsOff > 0 ? '+' : ''}${detectedPitch.centsOff}¢ · ${Math.round(detectedPitch.frequencyHz)} Hz)`
      : 'Intonation Gauge: play a note into your microphone';
    drawIntonationGauge(ctx, plotX, plotW, gaugeY, detectedPitch, readoutText, isDark);
  }

  _drawSaxFooter(ctx, config, laneGeoms, plotX, plotW, hitY, _footerH, detectedPitch, gameSnapshot, isDark) {
    const targetNotes = gameSnapshot?.waitNotes ?? [];
    const targetLaneSet = new Set();
    for (const n of targetNotes) {
      for (const idx of n.laneIndices ?? []) targetLaneSet.add(idx);
    }

    for (const g of laneGeoms) {
      const cx = g.x + g.w / 2;
      const cy = hitY + 26;
      const isLit = targetLaneSet.has(g.index);
      const r = Math.min(18, g.w * 0.38);

      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = isLit ? '#f59e0b' : isDark ? '#1e293b' : '#cbd5e1';
      ctx.fill();
      ctx.strokeStyle = isLit ? '#fef08a' : g.color;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = isLit ? '#090d16' : isDark ? '#e2e8f0' : '#0f172a';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.label, cx, cy);
    }

    const writtenOffset = config.transposition?.writtenOffset ?? 9;
    let readout = 'Laid-Down Key Stack: Left Hand (OCT..L-PK) | Right Hand (R1..R-PK)';
    if (detectedPitch) {
      const writtenName = midiToSaxNoteName(detectedPitch.nearestMidi + writtenOffset);
      const sign = detectedPitch.centsOff > 0 ? '+' : '';
      readout = `Mic: Written ${writtenName} (Concert ${detectedPitch.noteName} · ${sign}${detectedPitch.centsOff}¢)`;
    }
    drawIntonationGauge(ctx, plotX, plotW, hitY + 68, detectedPitch, readout, isDark);
  }

  _drawPianoFooter(ctx, config, laneGeoms, hitY, footerH, liveMidiSet, activeMidiByHand, isDark) {
    const keyTop = hitY + 2;
    const whiteH = footerH - 10;
    const blackH = whiteH * 0.62;
    const zones = [];
    const isCondensed = config?.layoutMode === 'condensed';
    const condensedStates = isCondensed ? resolveCondensedPianoKeyStates(config, liveMidiSet, activeMidiByHand) : null;

    for (const g of laneGeoms) {
      if (g.isAccidental) continue;
      const st = condensedStates?.get(g.index) ?? null;
      const pressed = isCondensed ? Boolean(st?.lh || st?.rh) : liveMidiSet.has(g.midi);
      roundRectPath(ctx, g.x + 0.5, keyTop, g.w - 1, whiteH, 4);
      if (isCondensed && st?.lh && st?.rh) {
        ctx.fillStyle = '#34d399';
        ctx.fill();
        ctx.fillStyle = '#38bdf8';
        ctx.fillRect(g.x + g.w * 0.5, keyTop + 1, Math.max(1, g.w * 0.5 - 1), whiteH - 2);
        roundRectPath(ctx, g.x + 0.5, keyTop, g.w - 1, whiteH, 4);
      } else {
        ctx.fillStyle = pressed ? (st?.lh && !st?.rh ? '#34d399' : '#38bdf8') : '#f8fafc';
        ctx.fill();
      }
      ctx.strokeStyle = isDark ? '#334155' : '#64748b';
      ctx.lineWidth = 1;
      ctx.stroke();

      if (isCondensed && (g.isC || pressed)) {
        ctx.fillStyle = pressed ? '#090d16' : '#334155';
        ctx.font = '700 8.5px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`R:${g.rhLabel || g.sublabel}`, g.x + g.w / 2, keyTop + whiteH - 18);
        ctx.fillText(`L:${g.lhLabel || ''}`, g.x + g.w / 2, keyTop + whiteH - 7);
      } else if (g.isC || pressed) {
        ctx.fillStyle = pressed ? '#090d16' : '#334155';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(g.sublabel, g.x + g.w / 2, keyTop + whiteH - 12);
      }

      zones.push({ midi: g.midi, x: g.x, y: keyTop, w: g.w, h: whiteH, isBlack: false });
    }

    for (const g of laneGeoms) {
      if (!g.isAccidental) continue;
      const st = condensedStates?.get(g.index) ?? null;
      const pressed = isCondensed ? Boolean(st?.lh || st?.rh) : liveMidiSet.has(g.midi);
      roundRectPath(ctx, g.x, keyTop, g.w, blackH, 3);
      if (isCondensed && st?.lh && st?.rh) {
        ctx.fillStyle = '#10b981';
        ctx.fill();
        ctx.fillStyle = '#c084fc';
        ctx.fillRect(g.x + g.w * 0.5, keyTop + 1, Math.max(1, g.w * 0.5 - 1), blackH - 2);
        roundRectPath(ctx, g.x, keyTop, g.w, blackH, 3);
      } else {
        ctx.fillStyle = pressed ? (st?.lh && !st?.rh ? '#10b981' : '#c084fc') : '#0f172a';
        ctx.fill();
      }
      ctx.strokeStyle = pressed ? '#fef08a' : '#334155';
      ctx.lineWidth = 1;
      ctx.stroke();

      zones.push({ midi: g.midi, x: g.x, y: keyTop, w: g.w, h: blackH, isBlack: true });
    }

    this.pianoHitZones = zones;
  }

  _drawConcertinaZonesAndAir(
    ctx,
    config,
    laneGeoms,
    { plotX, plotW, headerH, hitY, trackH, songTime, pxPerSec, isDark },
  ) {
    const lhRight = laneGeoms[4].x + laneGeoms[4].w;
    const rhLeft = laneGeoms[5].x;
    const gapW = rhLeft - lhRight;
    const gapMidX = (lhRight + rhLeft) / 2;

    // Dark recessed Center Bellows Channel + neutral slate trims
    ctx.fillStyle = isDark ? '#060a14' : '#cbd5e1';
    ctx.fillRect(lhRight, headerH, gapW, trackH);
    ctx.fillStyle = isDark ? '#3e4a63' : '#94a3b8';
    ctx.fillRect(lhRight, headerH, 2, trackH);
    ctx.fillRect(rhLeft - 2, headerH, 2, trackH);

    // Floor Bellows Push/Pull zones & center chevrons
    for (const zone of config.bellowsZones ?? []) {
      const yBot = Math.min(hitY, hitY - (zone.startTime - songTime) * pxPerSec);
      const yTop = Math.max(headerH, hitY - (zone.endTime - songTime) * pxPerSec);
      if (yTop >= hitY || yBot <= headerH || yBot <= yTop) continue;
      const color = zone.direction === 'pull' ? '#00b4ff' : '#ff6b2b';

      ctx.save();
      ctx.globalAlpha = 0.08;
      ctx.fillStyle = color;
      ctx.fillRect(plotX, yTop, plotW, yBot - yTop);
      ctx.globalAlpha = 0.22;
      ctx.fillRect(lhRight + 2, yTop, Math.max(4, gapW - 4), yBot - yTop);

      ctx.globalAlpha = 0.9;
      ctx.fillStyle = color;
      ctx.font = '900 12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const chev = zone.direction === 'pull' ? '<>' : '><';
      for (let y = yBot - 18; y >= yTop + 14; y -= 58) {
        ctx.fillText(chev, gapMidX, y);
      }
      ctx.restore();
    }

    // [AIR] thumb-valve cues
    for (const cue of config.airCues ?? []) {
      const y = hitY - (cue.timeSec - songTime) * pxPerSec;
      if (y < headerH || y > hitY) continue;
      ctx.save();
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 2;
      ctx.setLineDash?.([6, 4]);
      ctx.beginPath();
      ctx.moveTo(plotX, y);
      ctx.lineTo(plotX + plotW, y);
      ctx.stroke();
      ctx.setLineDash?.([]);
      roundRectPath(ctx, gapMidX - 28, y - 9, 56, 18, 9);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
      ctx.fillStyle = '#090d16';
      ctx.font = '900 9.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('[AIR]', gapMidX, y + 0.5);
      ctx.restore();
    }
  }

  _drawConcertinaNote(ctx, note, siblings, config, laneGeoms, yTop, yBottom, isWaitingTarget, isDark) {
    const g = laneGeoms[note.primaryLane];
    if (!g) return;
    const rowCount = config.rowCount ?? config.rows?.length ?? 3;
    const activeRows =
      Array.isArray(note.activeRowIndices) && note.activeRowIndices.length > 0
        ? note.activeRowIndices.map((r) => Math.max(0, Math.min(rowCount - 1, Number(r))))
        : [Math.max(0, Math.min(rowCount - 1, Number(note.rowIndex ?? 1)))];
    const activeRowSet = new Set(activeRows);
    const boxW = Math.min(g.w - 4, 48);
    const boxX = g.x + (g.w - boxW) / 2;
    const boxH = rowCount === 2 ? 26 : 34;
    const boxY = yBottom - boxH;
    const cx = g.x + g.w / 2;

    // 1. Vibrant Sustain Tail framed by thin neutral rails
    if (yBottom - yTop > boxH + 6) {
      const tailW = Math.min(12, boxW * 0.34);
      const tailH = yBottom - yTop - boxH * 0.45;
      ctx.save();
      ctx.fillStyle = isDark ? '#3e4a63' : '#64748b';
      ctx.globalAlpha *= 0.6;
      roundRectPath(ctx, cx - tailW / 2 - 2, yTop, tailW + 4, tailH, 5);
      ctx.fill();
      ctx.fillStyle = note.color;
      ctx.globalAlpha = note.unscored ? 0.55 : 0.85;
      roundRectPath(ctx, cx - tailW / 2, yTop, tailW, tailH, 4);
      ctx.fill();
      ctx.restore();
    }

    // 2. Horizontal tie-bar across visual chord siblings
    if (siblings && siblings.length > 1) {
      let minX = cx;
      let maxX = cx;
      for (const sib of siblings) {
        const sg = laneGeoms[sib.primaryLane];
        if (!sg) continue;
        const scx = sg.x + sg.w / 2;
        if (scx < minX) minX = scx;
        if (scx > maxX) maxX = scx;
      }
      if (maxX > minX) {
        const tieY = boxY + boxH * 0.5;
        ctx.save();
        ctx.strokeStyle = note.color;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(minX, tieY);
        ctx.lineTo(maxX, tieY);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. 2- or 3-rung bracket card (inner=0 bottom .. outer=rowCount-1 top)
    roundRectPath(ctx, boxX, boxY, boxW, boxH, 6);
    ctx.fillStyle = isDark ? '#090d16' : '#f8fafc';
    ctx.fill();
    ctx.strokeStyle = isWaitingTarget ? note.color : isDark ? 'rgba(43, 48, 60, 0.7)' : '#64748b';
    ctx.lineWidth = isWaitingTarget ? 2.2 : 1.4;
    ctx.stroke();

    const rowPitch = (boxH - 6) / rowCount;
    for (let r = 0; r < rowCount; r += 1) {
      const cy = boxY + boxH - 3 - (r + 0.5) * rowPitch;
      if (activeRowSet.has(r)) {
        roundRectPath(ctx, boxX + 3, cy - 3.6, boxW - 6, 7.2, 3);
        ctx.fillStyle = note.color;
        ctx.fill();
      } else {
        ctx.save();
        ctx.globalAlpha *= 0.45;
        ctx.fillStyle = '#2b303c';
        ctx.fillRect(boxX + 4, cy - 1.2, boxW - 8, 2.4);
        ctx.restore();
      }
    }

    // 4. Overhead directional badge (» R6 / « L4)
    ctx.font = '800 10px system-ui, sans-serif';
    const tw = ctx.measureText(note.badgeText).width;
    const pillW = tw + 12;
    const pillY = boxY - 11;
    roundRectPath(ctx, cx - pillW / 2, pillY - 7.5, pillW, 15, 7.5);
    ctx.fillStyle = isDark ? 'rgba(9, 13, 22, 0.92)' : 'rgba(255, 255, 255, 0.94)';
    ctx.fill();
    ctx.strokeStyle = note.color;
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(note.badgeText, cx, pillY + 0.5);
  }

  _drawConcertinaFooter(
    ctx,
    config,
    laneGeoms,
    notes,
    songTime,
    plotX,
    _plotW,
    hitY,
    _footerH,
    detectedPitch,
    gameSnapshot,
    isDark,
  ) {
    if (laneGeoms.length < 10) return;
    const rows = config.rows ?? [];
    const rCount = rows.length;
    const lhX = laneGeoms[0].x;
    const lhW = laneGeoms[4].x + laneGeoms[4].w - lhX;
    const rhX = laneGeoms[5].x;
    const rhW = laneGeoms[9].x + laneGeoms[9].w - rhX;

    const highlightedRows = new Map();
    for (const wn of gameSnapshot?.waitNotes ?? []) {
      const hand = laneGeoms[wn.primaryLane]?.hand;
      if (!hand) continue;
      for (const rIdx of wn.activeRowIndices ?? [wn.rowIndex]) {
        if (rIdx != null) highlightedRows.set(`${hand}:${rIdx}`, wn.color);
      }
    }
    if (detectedPitch && detectedPitch.confidence >= 0.6) {
      const detectedMidis = new Set([detectedPitch.nearestMidi]);
      for (const p of detectedPitch.detectedPitches ?? []) {
        detectedMidis.add(p.nearestMidi ?? p.midi);
      }
      for (const n of notes) {
        if (Math.abs(n.startTime - songTime) <= 0.45 && detectedMidis.has(n.targetMidi)) {
          const hand = laneGeoms[n.primaryLane]?.hand;
          if (!hand) continue;
          for (const rIdx of n.activeRowIndices ?? [n.rowIndex]) {
            if (rIdx != null) highlightedRows.set(`${hand}:${rIdx}`, n.color);
          }
        }
      }
    }

    const rowPitch = rCount === 2 ? 15 : 12;
    const gateTop = hitY + 4;
    const gateH = rCount * rowPitch + 6;
    for (let rowIdx = 0; rowIdx < rCount; rowIdx += 1) {
      const cy = gateTop + gateH - 3 - (rowIdx + 0.5) * rowPitch;
      for (const [hand, sx, sw] of [
        ['lh', lhX, lhW],
        ['rh', rhX, rhW],
      ]) {
        const hitColor = highlightedRows.get(`${hand}:${rowIdx}`) ?? null;
        ctx.save();
        ctx.globalAlpha = hitColor ? 0.95 : 0.3;
        ctx.fillStyle = hitColor ?? '#64748b';
        roundRectPath(ctx, sx + 2, cy - (hitColor ? 3.5 : 2), sw - 4, hitColor ? 7 : 4, 3);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = isDark ? '#cbd5e1' : '#334155';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(rows[rowIdx].shortLabel, plotX + 4, cy);
    }

    const colLabelY = gateTop + gateH + 14;
    for (const g of laneGeoms) {
      const cx = g.x + g.w / 2;
      ctx.fillStyle = g.isReach ? (isDark ? '#94a3b8' : '#475569') : isDark ? '#e2e8f0' : '#0f172a';
      ctx.font = '700 10.5px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(g.label, cx, colLabelY);
      if (g.sublabel) {
        ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
        ctx.font = '600 9px system-ui, sans-serif';
        ctx.fillText(g.sublabel, cx, colLabelY + 12);
      }
    }
  }
}

export { Highway2DRenderer as HighwayRenderer };
