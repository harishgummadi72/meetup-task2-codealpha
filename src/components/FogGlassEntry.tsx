import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ArrowRight, Sparkles } from 'lucide-react';
import { MeetupLogo } from './BrandMark';

const HERO_IMAGE = '/src/assets/images/meetup_hero_studio_1798606646621.jpg';
const BRUSH_RADIUS = 68;
const DROP_COUNT = 128;
const TRICKLE_COUNT = 7;
const CLEAR_THRESHOLD = 0.34;

interface Drop {
  x: number;
  y: number;
  r: number;
  vy: number;
  aspect: number;
  trickling: boolean;
  wobblePhase: number;
  wobbleAmp: number;
  lastStampY: number;
}

interface WelcomeDrip {
  x: number;
  startY: number;
  y: number;
  len: number;
  speed: number;
  delay: number;
  r: number;
}

function createDrops(w: number, h: number): Drop[] {
  const drops: Drop[] = [];
  for (let i = 0; i < DROP_COUNT; i++) {
    const trickling = i < TRICKLE_COUNT;
    const r = trickling ? 2.6 + Math.random() * 1.8 : 1.7 + Math.random() * 4.8;
    const y = trickling ? Math.random() * h * 0.5 : Math.random() * h;
    drops.push({
      x: Math.random() * w,
      y,
      r,
      vy: trickling ? 16 + Math.random() * 24 : 0,
      aspect: 1.15 + Math.random() * 0.32,
      trickling,
      wobblePhase: Math.random() * Math.PI * 2,
      wobbleAmp: 0.25 + Math.random() * 0.5,
      lastStampY: y,
    });
  }
  return drops;
}

function paintRefractionSource(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  img: HTMLImageElement | null,
) {
  ctx.clearRect(0, 0, w, h);

  // Rich atmospheric forest-olive backdrop inspired by Meetup botanical palette
  const baseGrad = ctx.createLinearGradient(0, 0, w * 0.8, h);
  baseGrad.addColorStop(0, '#1C2414');
  baseGrad.addColorStop(0.5, '#2A351B');
  baseGrad.addColorStop(1, '#141B0F');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  if (img && img.complete && img.naturalWidth > 0) {
    const imgRatio = img.naturalWidth / img.naturalHeight;
    const canvasRatio = w / h;
    let drawW = w;
    let drawH = h;
    let dx = 0;
    let dy = 0;
    if (canvasRatio > imgRatio) {
      drawH = w / imgRatio;
      dy = (h - drawH) / 2;
    } else {
      drawW = h * imgRatio;
      dx = (w - drawW) / 2;
    }
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.drawImage(img, dx, dy, drawW, drawH);
    ctx.restore();
  }

  // Soft Warm Lime & Sage bokeh orbs that shine beautifully inside refracting raindrops
  const orbs = [
    { x: w * 0.18, y: h * 0.22, r: Math.max(w, h) * 0.32, c: 'rgba(207, 255, 116, 0.24)' },
    { x: w * 0.82, y: h * 0.18, r: Math.max(w, h) * 0.28, c: 'rgba(237, 241, 230, 0.18)' },
    { x: w * 0.72, y: h * 0.76, r: Math.max(w, h) * 0.34, c: 'rgba(207, 255, 116, 0.18)' },
    { x: w * 0.28, y: h * 0.78, r: Math.max(w, h) * 0.26, c: 'rgba(143, 168, 96, 0.20)' },
    { x: w * 0.5, y: h * 0.48, r: Math.max(w, h) * 0.18, c: 'rgba(207, 255, 116, 0.14)' },
  ];
  for (const orb of orbs) {
    const g = ctx.createRadialGradient(orb.x, orb.y, 0, orb.x, orb.y, orb.r);
    g.addColorStop(0, orb.c);
    g.addColorStop(1, 'rgba(28, 36, 20, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
}

function paintFogLayer(
  fogCtx: CanvasRenderingContext2D,
  srcCanvas: HTMLCanvasElement,
  w: number,
  h: number,
) {
  fogCtx.clearRect(0, 0, w, h);

  // Blurred atmospheric scene underneath the frosted glass
  fogCtx.save();
  fogCtx.filter = 'blur(18px) saturate(1.1)';
  fogCtx.drawImage(srcCanvas, -28, -28, w + 56, h + 56);
  fogCtx.restore();

  // Frosted botanical condensation sheen
  const mist = fogCtx.createLinearGradient(0, 0, 0, h);
  mist.addColorStop(0, 'rgba(218, 228, 204, 0.34)');
  mist.addColorStop(0.5, 'rgba(200, 212, 184, 0.42)');
  mist.addColorStop(1, 'rgba(28, 36, 20, 0.48)');
  fogCtx.fillStyle = mist;
  fogCtx.fillRect(0, 0, w, h);

  // Soft cloudy condensation pockets
  for (let i = 0; i < 24; i++) {
    const cx = ((i * 197.3) % 100) * 0.01 * w;
    const cy = ((i * 131.7 + 19) % 100) * 0.01 * h;
    const cr = 110 + ((i * 53) % 190);
    const cg = fogCtx.createRadialGradient(cx, cy, 0, cx, cy, cr);
    cg.addColorStop(0, i % 3 === 0 ? 'rgba(237, 241, 230, 0.16)' : 'rgba(207, 255, 116, 0.07)');
    cg.addColorStop(1, 'rgba(237, 241, 230, 0)');
    fogCtx.fillStyle = cg;
    fogCtx.fillRect(cx - cr, cy - cr, cr * 2, cr * 2);
  }
}

export function FogGlassEntry({
  mode = 'entry',
  userName,
  onComplete,
}: {
  mode?: 'entry' | 'welcome';
  userName?: string;
  onComplete: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const completedRef = useRef(false);
  const hasInteractedRef = useRef(false);
  const [exiting, setExiting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [hasInteracted, setHasInteracted] = useState(false);

  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    setExiting(true);
    window.setTimeout(() => {
      onComplete();
    }, mode === 'welcome' ? 520 : 620);
  }, [onComplete, mode]);

  // Keyboard accessibility: Escape / Enter / Space skips immediately
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        finish();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [finish]);

  // Respect prefers-reduced-motion
  useEffect(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      const t = window.setTimeout(finish, mode === 'welcome' ? 400 : 120);
      return () => window.clearTimeout(t);
    }
  }, [finish, mode]);

  // Interactive Fog Canvas + Refracting Raindrops
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let raf = 0;
    let disposed = false;
    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 1.5);

    const srcCanvas = document.createElement('canvas');
    const srcCtx = srcCanvas.getContext('2d');
    const fogCanvas = document.createElement('canvas');
    const fogCtx = fogCanvas.getContext('2d');
    if (!srcCtx || !fogCtx) return;

    let drops: Drop[] = [];
    const GRID_COLS = 18;
    const GRID_ROWS = 12;
    let clearedCells = new Uint8Array(GRID_COLS * GRID_ROWS);
    let clearedCount = 0;
    let lastPoint: { x: number; y: number } | null = null;
    let lastProgressUpdate = 0;

    // Welcome drip state (for post-login "welcome back" curtain)
    const firstName = userName?.trim().split(/\s+/)[0];
    const welcomeText = firstName ? `welcome back, ${firstName.toLowerCase()}` : 'welcome back';
    const welcomeStart = performance.now();
    let welcomeDrips: WelcomeDrip[] = [];

    const heroImg = new Image();
    heroImg.crossOrigin = 'anonymous';
    heroImg.src = HERO_IMAGE;

    function buildWelcomeDrips(w: number, h: number) {
      const span = Math.min(w * 0.68, 480);
      const startX = (w - span) / 2;
      const baseY = h * 0.5 + 14;
      const list: WelcomeDrip[] = [];
      for (let i = 0; i < 16; i++) {
        const x = startX + (span * i) / 15 + (Math.random() - 0.5) * 14;
        list.push({
          x,
          startY: baseY,
          y: baseY,
          len: 36 + Math.random() * 92,
          speed: 38 + Math.random() * 44,
          delay: 260 + Math.random() * 520,
          r: 2.2 + Math.random() * 2.4,
        });
      }
      welcomeDrips = list;
    }

    function setupSize() {
      if (!canvas || !srcCtx || !fogCtx) return;
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 1.5);

      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);

      srcCanvas.width = Math.max(1, width);
      srcCanvas.height = Math.max(1, height);
      fogCanvas.width = Math.max(1, width);
      fogCanvas.height = Math.max(1, height);

      paintRefractionSource(srcCtx, width, height, heroImg.complete ? heroImg : null);
      paintFogLayer(fogCtx, srcCanvas, width, height);

      drops = createDrops(width, height);
      clearedCells = new Uint8Array(GRID_COLS * GRID_ROWS);
      clearedCount = 0;
      if (mode === 'welcome') buildWelcomeDrips(width, height);
    }

    setupSize();

    heroImg.onload = () => {
      if (disposed || !srcCtx || !fogCtx) return;
      paintRefractionSource(srcCtx, width, height, heroImg);
      if (clearedCount === 0) {
        paintFogLayer(fogCtx, srcCanvas, width, height);
      }
    };

    function markCleared(x: number, y: number, radius: number) {
      const cellW = width / GRID_COLS;
      const cellH = height / GRID_ROWS;
      const minC = Math.max(0, Math.floor((x - radius * 0.72) / cellW));
      const maxC = Math.min(GRID_COLS - 1, Math.floor((x + radius * 0.72) / cellW));
      const minR = Math.max(0, Math.floor((y - radius * 0.72) / cellH));
      const maxR = Math.min(GRID_ROWS - 1, Math.floor((y + radius * 0.72) / cellH));

      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const idx = r * GRID_COLS + c;
          if (clearedCells[idx] === 0) {
            clearedCells[idx] = 1;
            clearedCount++;
          }
        }
      }
    }

    function stampWipe(
      x: number,
      y: number,
      radius = BRUSH_RADIUS,
      track = true,
      strength = 1,
    ) {
      if (!fogCtx) return;
      fogCtx.save();
      fogCtx.globalCompositeOperation = 'destination-out';
      const grad = fogCtx.createRadialGradient(x, y, radius * 0.14, x, y, radius);
      grad.addColorStop(0, `rgba(0,0,0,${strength})`);
      grad.addColorStop(0.58, `rgba(0,0,0,${strength * 0.78})`);
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      fogCtx.fillStyle = grad;
      fogCtx.beginPath();
      fogCtx.arc(x, y, radius, 0, Math.PI * 2);
      fogCtx.fill();
      fogCtx.restore();

      if (track) {
        markCleared(x, y, radius);
        const pct = Math.min(1, clearedCount / (GRID_COLS * GRID_ROWS));
        const now = performance.now();
        if (now - lastProgressUpdate > 60 || pct >= CLEAR_THRESHOLD) {
          lastProgressUpdate = now;
          setProgress(Math.round(pct / CLEAR_THRESHOLD * 100));
        }
        if (pct >= CLEAR_THRESHOLD && !completedRef.current) {
          finish();
        }
      }
    }

    function wipeSegment(x: number, y: number) {
      if (!hasInteractedRef.current) {
        hasInteractedRef.current = true;
        setHasInteracted(true);
      }
      if (lastPoint) {
        const dx = x - lastPoint.x;
        const dy = y - lastPoint.y;
        const dist = Math.hypot(dx, dy);
        const steps = Math.max(1, Math.min(14, Math.floor(dist / 14)));
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          stampWipe(lastPoint.x + dx * t, lastPoint.y + dy * t, BRUSH_RADIUS, true);
        }
      } else {
        stampWipe(x, y, BRUSH_RADIUS, true);
      }
      lastPoint = { x, y };
    }

    function onPointerMove(e: PointerEvent) {
      if (mode !== 'entry' || completedRef.current) return;
      wipeSegment(e.clientX, e.clientY);
    }

    function onPointerDown(e: PointerEvent) {
      if (mode !== 'entry' || completedRef.current) return;
      lastPoint = null;
      wipeSegment(e.clientX, e.clientY);
    }

    function onPointerUp() {
      lastPoint = null;
    }

    function onResize() {
      setupSize();
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('resize', onResize);

    // Auto-complete welcome curtain gracefully after ~1.65s
    let welcomeTimer = 0;
    if (mode === 'welcome') {
      welcomeTimer = window.setTimeout(finish, 1650);
    }

    function drawDrop(d: Drop) {
      const rx = d.r;
      const ry = d.r * d.aspect;

      // Soft bottom shadow under glass bead
      ctx!.save();
      ctx!.beginPath();
      ctx!.ellipse(d.x, d.y + 1.4, rx * 1.05, ry * 1.05, 0, 0, Math.PI * 2);
      ctx!.fillStyle = 'rgba(18, 24, 12, 0.34)';
      ctx!.fill();

      // Clip to raindrop lens and invert refracted scene inside it (matches reference technique)
      ctx!.beginPath();
      ctx!.ellipse(d.x, d.y, rx, ry, 0, 0, Math.PI * 2);
      ctx!.clip();

      ctx!.save();
      ctx!.translate(d.x, d.y);
      ctx!.scale(1, -1);
      ctx!.drawImage(
        srcCanvas,
        d.x - rx * 1.8,
        d.y - ry * 1.8,
        rx * 3.6,
        ry * 3.6,
        -rx,
        -ry,
        rx * 2,
        ry * 2,
      );
      ctx!.restore();

      // Inner botanical glass tint & bright bottom bounce
      const inner = ctx!.createRadialGradient(
        d.x - rx * 0.28,
        d.y - ry * 0.3,
        rx * 0.08,
        d.x,
        d.y,
        ry * 1.1,
      );
      inner.addColorStop(0, 'rgba(237, 241, 230, 0.55)');
      inner.addColorStop(0.42, 'rgba(207, 255, 116, 0.14)');
      inner.addColorStop(1, 'rgba(24, 31, 15, 0.32)');
      ctx!.fillStyle = inner;
      ctx!.fillRect(d.x - rx - 1, d.y - ry - 1, rx * 2 + 2, ry * 2 + 2);

      // Specular crescent highlight
      ctx!.beginPath();
      ctx!.ellipse(d.x - rx * 0.32, d.y - ry * 0.34, rx * 0.26, ry * 0.18, -0.45, 0, Math.PI * 2);
      ctx!.fillStyle = 'rgba(237, 241, 230, 0.85)';
      ctx!.fill();
      ctx!.restore();
    }

    let lastTime = performance.now();

    function render(now: number) {
      if (disposed) return;
      const dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      // Trickle a few drops downwards leaving delicate wet rivulets in the mist
      for (const d of drops) {
        if (!d.trickling) continue;
        d.y += d.vy * dt;
        d.x += Math.sin(now * 0.002 + d.wobblePhase) * d.wobbleAmp * dt * 8;
        if (Math.abs(d.y - d.lastStampY) > 4) {
          stampWipe(d.x, d.y, d.r * 1.15, false, 0.36);
          d.lastStampY = d.y;
        }
        if (d.y > height + 20) {
          d.y = -18;
          d.lastStampY = d.y;
          d.x = Math.random() * width;
        }
      }

      // Draw transparent-backed fog canvas so the live Meetup login page reveals underneath
      ctx!.clearRect(0, 0, width, height);
      ctx!.drawImage(fogCanvas, 0, 0);

      // Draw refracting glass raindrops over the still-fogged regions
      for (const d of drops) {
        if (mode === 'entry') {
          const c = Math.min(GRID_COLS - 1, Math.max(0, Math.floor((d.x / width) * GRID_COLS)));
          const r = Math.min(GRID_ROWS - 1, Math.max(0, Math.floor((d.y / height) * GRID_ROWS)));
          if (clearedCells[r * GRID_COLS + c] === 1 && !d.trickling) continue;
        }
        drawDrop(d);
      }

      // Welcome condensation handwriting with dripping trails
      if (mode === 'welcome') {
        const elapsed = now - welcomeStart;
        const alpha = Math.min(1, elapsed / 300);

        ctx!.save();
        ctx!.globalAlpha = alpha;
        ctx!.font = `italic 600 ${Math.min(58, Math.max(36, width * 0.05))}px Georgia, "Times New Roman", serif`;
        ctx!.textAlign = 'center';
        ctx!.textBaseline = 'middle';
        ctx!.shadowColor = 'rgba(20, 27, 15, 0.65)';
        ctx!.shadowBlur = 24;
        ctx!.fillStyle = 'rgba(237, 241, 230, 0.94)';
        ctx!.fillText(welcomeText, width / 2, height * 0.5);

        ctx!.shadowBlur = 0;
        ctx!.strokeStyle = 'rgba(207, 255, 116, 0.35)';
        ctx!.lineWidth = 0.8;
        ctx!.strokeText(welcomeText, width / 2, height * 0.5);

        // Animated water drips falling beneath the written message
        for (const dr of welcomeDrips) {
          if (elapsed < dr.delay) continue;
          const dripT = Math.min(dr.len, ((elapsed - dr.delay) / 1000) * dr.speed);
          const grad = ctx!.createLinearGradient(dr.x, dr.startY, dr.x, dr.startY + dripT);
          grad.addColorStop(0, 'rgba(237, 241, 230, 0.55)');
          grad.addColorStop(1, 'rgba(207, 255, 116, 0.35)');
          ctx!.strokeStyle = grad;
          ctx!.lineWidth = dr.r * 0.78;
          ctx!.lineCap = 'round';
          ctx!.beginPath();
          ctx!.moveTo(dr.x, dr.startY);
          ctx!.lineTo(dr.x, dr.startY + dripT);
          ctx!.stroke();

          ctx!.beginPath();
          ctx!.arc(dr.x, dr.startY + dripT, dr.r * 0.7, 0, Math.PI * 2);
          ctx!.fillStyle = 'rgba(237, 241, 230, 0.88)';
          ctx!.fill();
        }
        ctx!.restore();
      }

      raf = requestAnimationFrame(render);
    }

    raf = requestAnimationFrame(render);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      if (welcomeTimer) window.clearTimeout(welcomeTimer);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);
    };
  }, [finish, mode, userName]);

  return (
    <AnimatePresence>
      {!exiting && (
        <motion.div
          key="fog-glass-curtain"
          initial={{ opacity: mode === 'welcome' ? 0 : 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.015 }}
          transition={{ duration: mode === 'welcome' ? 0.5 : 0.6, ease: [0.22, 1, 0.36, 1] }}
          onClick={mode === 'welcome' ? finish : undefined}
          className="fixed inset-0 z-50 overflow-hidden select-none touch-none"
          aria-label={mode === 'entry' ? 'Fogged glass entry screen' : 'Welcome transition'}
        >
          <canvas
            ref={canvasRef}
            className="block h-full w-full cursor-crosshair"
          />

          {/* Top subtle brand bar on Entry mode */}
          {mode === 'entry' && (
            <div className="pointer-events-none fixed inset-x-0 top-0 flex items-center justify-between px-6 py-5 sm:px-10">
              <MeetupLogo size={30} inverted />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  finish();
                }}
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[#EDF1E6]/25 bg-[#1C2414]/60 px-4 py-1.5 text-xs font-semibold text-[#EDF1E6] backdrop-blur-md transition-colors hover:border-[#CFFF74]/60 hover:bg-[#1C2414]/85 hover:text-[#CFFF74] cursor-pointer"
              >
                Skip fog
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Centered minimal prompt that fades gently as soon as user starts wiping */}
          {mode === 'entry' && (
            <motion.div
              animate={{ opacity: hasInteracted ? 0 : 1, y: hasInteracted ? -10 : 0 }}
              transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
              className="pointer-events-none fixed inset-0 flex flex-col items-center justify-center px-6 text-center"
            >
              <div className="inline-flex items-center gap-1.5 rounded-full border border-[#CFFF74]/30 bg-[#1C2414]/45 px-3.5 py-1 text-[11px] font-semibold tracking-[0.14em] uppercase text-[#CFFF74] backdrop-blur-md mb-4">
                <Sparkles className="h-3 w-3" />
                Frosted Glass Entry
              </div>
              <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#EDF1E6] drop-shadow-[0_6px_28px_rgba(20,27,15,0.65)]">
                Wipe the fog to enter
              </h1>
              <p className="mt-3 text-sm sm:text-base text-[#D7E1C8] max-w-md drop-shadow-[0_2px_14px_rgba(20,27,15,0.55)]">
                Move your cursor or swipe across the glass to clear the mist and reveal your login screen.
              </p>

              {/* Animated gentle wipe gesture cue */}
              <div className="mt-8 relative h-9 w-48 rounded-full border border-[#EDF1E6]/25 bg-[#1C2414]/30 backdrop-blur-sm overflow-hidden">
                <motion.span
                  animate={{ x: [-16, 148, -16] }}
                  transition={{ duration: 2.8, repeat: Infinity, ease: 'easeInOut' }}
                  className="absolute top-1/2 -translate-y-1/2 left-4 h-5 w-5 rounded-full bg-[#CFFF74]/90 shadow-[0_0_16px_rgba(207,255,116,0.75)]"
                />
              </div>
            </motion.div>
          )}

          {/* Subtle progress bar along the bottom as user clears the fog */}
          {mode === 'entry' && (
            <div className="pointer-events-none fixed inset-x-0 bottom-7 flex flex-col items-center gap-2 px-6">
              <div className="flex flex-col items-center gap-2 rounded-full border border-[#EDF1E6]/18 bg-[#1C2414]/45 px-4 py-2 backdrop-blur-md">
                <div className="w-40 h-1 rounded-full bg-[#EDF1E6]/20 overflow-hidden">
                  <motion.div
                    className="h-full rounded-full bg-[#CFFF74]"
                    initial={{ width: '0%' }}
                    animate={{ width: `${Math.min(100, progress)}%` }}
                    transition={{ duration: 0.14 }}
                  />
                </div>
                <span className="text-[11px] font-medium tracking-wider uppercase text-[#EDF1E6]/90">
                  {progress > 0 ? `${Math.min(100, progress)}% cleared` : 'Press Esc or click Skip anytime'}
                </span>
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
