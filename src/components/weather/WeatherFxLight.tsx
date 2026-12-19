import { useEffect, useRef, type CSSProperties } from 'react';
import type { WeatherFxMode, WeatherFxProps } from './weatherFxShared';
import { isEdgeOnlyFxMode, maxDpr, particleBudget } from './weatherFxShared';

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  len: number;
  size: number;
  life: number;
};

type LightProps = WeatherFxProps & {
  /** denser particles / stronger precip when Full quality is selected */
  quality?: 'light' | 'full';
};

function spawn(
  p: Particle,
  w: number,
  h: number,
  primary: string,
  wind: number,
  precip: number,
  mode: WeatherFxMode = 'immersive'
) {
  const edgeOnly = isEdgeOnlyFxMode(mode);
  p.life = 0.5 + Math.random();
  if (primary === 'snow') {
    p.x = Math.random() * w;
    p.y = Math.random() * h * (edgeOnly ? 0.55 : 1);
    p.vx = (Math.random() - 0.5) * 0.4 + wind * 0.6;
    p.vy = 0.35 + Math.random() * 0.55;
    p.len = 0;
    p.size = 1.2 + Math.random() * 2.2;
  } else if (primary === 'rain' || primary === 'storm') {
    const drizzle = primary === 'rain' && precip < 0.4;
    if (edgeOnly) {
      const band = Math.random();
      if (band < 0.45) {
        p.x = Math.random() < 0.5 ? Math.random() * w * 0.22 : w * (0.78 + Math.random() * 0.22);
        p.y = Math.random() * h * 0.7;
      } else {
        p.x = Math.random() * w;
        p.y = Math.random() * h * 0.35;
      }
    } else if (mode === 'hub') {
      // Full-pane coverage (including left edge). Slight x overscan so streaks aren't clipped.
      p.x = Math.random() * (w + 24) - 12;
      p.y = Math.random() * h;
    } else {
      p.x = Math.random() * w;
      p.y = -10 - Math.random() * h * (drizzle ? 0.55 : 0.35);
    }
    // Hub: near-vertical fall — any sustained +vx empties the left column over time.
    if (mode === 'hub') {
      p.vx = (Math.random() - 0.5) * 0.35;
    } else {
      p.vx = wind * (drizzle ? 1.1 : 2.2) + (drizzle ? 0.25 : 0.55);
    }
    p.vy = drizzle
      ? 3.2 + Math.random() * 2.8 + precip * 2
      : 7.5 + Math.random() * 7 + precip * 5;
    p.len = drizzle
      ? 4 + Math.random() * 6 + precip * 4
      : 12 + Math.random() * 18 + precip * 10;
    p.size = drizzle ? 0.7 : 1;
  } else {
    const edge = Math.random();
    if (edge < 0.45 || edgeOnly) {
      p.x = Math.random() < 0.5 ? Math.random() * w * 0.2 : w * (0.8 + Math.random() * 0.2);
      p.y = Math.random() * h;
    } else if (edge < 0.65) {
      p.x = Math.random() * w;
      p.y = Math.random() < 0.5 ? Math.random() * h * 0.18 : h * (0.82 + Math.random() * 0.18);
    } else {
      p.x = Math.random() * w;
      p.y = Math.random() * h;
    }
    p.vx = (Math.random() - 0.5) * 0.25 + wind * 0.2;
    p.vy = (Math.random() - 0.5) * 0.2;
    p.len = 0;
    p.size = 1 + Math.random() * 2.5;
  }
}

export default function WeatherFxLight({
  atmosphere,
  mode,
  paused = false,
  className = '',
  quality = 'light',
}: LightProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    let raf = 0;
    let running = true;
    const particles: Particle[] = [];
    const { primary, intensity, precip, wind, warmth, palette } = atmosphere;
    const count = particleBudget(mode, intensity, primary, quality, precip);
    const full = quality === 'full';
    const drizzle = primary === 'rain' && precip < 0.4;

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, maxDpr(mode, quality));
      const w = Math.max(1, Math.floor(rect.width));
      const h = Math.max(1, Math.floor(rect.height));
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      while (particles.length < count) {
        const p = { x: 0, y: 0, vx: 0, vy: 0, len: 0, size: 1, life: 1 };
        spawn(p, w, h, primary, wind, precip, mode);
        particles.push(p);
      }
      particles.length = count;
      // Re-seed positions on resize so a narrow first measure can't leave a permanent void.
      for (const p of particles) spawn(p, w, h, primary, wind, precip, mode);
    };

    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    const drawClouds = (w: number, h: number, t: number) => {
      if (primary === 'clear' && warmth > 0.7 && mode === 'immersive') return;
      const edgeOnly = isEdgeOnlyFxMode(mode);
      const n = edgeOnly ? 3 : full ? 5 : 4;
      for (let i = 0; i < n; i++) {
        const x = ((t * (8 + i * 3) * (0.4 + wind) + i * 180) % (w + 220)) - 110;
        const y = h * (0.06 + i * 0.05);
        const rw = 90 + i * 28;
        const rh = 28 + i * 8;
        const g = ctx.createRadialGradient(x, y, 4, x, y, rw);
        const a = (edgeOnly ? 0.14 : mode === 'hub' ? 0.17 : full ? 0.2 : 0.16) * intensity;
        g.addColorStop(0, `rgba(245, 235, 220, ${a})`);
        g.addColorStop(1, 'rgba(245, 235, 220, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.ellipse(x, y, rw, rh, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    let last = performance.now();
    const tick = (now: number) => {
      if (!running) return;
      raf = requestAnimationFrame(tick);
      if (paused || document.hidden) {
        last = now;
        return;
      }
      const dt = Math.min(40, now - last) / 16.67;
      last = now;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      ctx.clearRect(0, 0, w, h);

      if (mode === 'immersive') {
        const veil = ctx.createLinearGradient(0, 0, 0, h);
        veil.addColorStop(0, palette.fog);
        veil.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = veil;
        ctx.fillRect(0, 0, w, h * 0.55);

        if (primary === 'clear' || primary === 'hot' || primary === 'cold') {
          const sunX = primary === 'cold' ? w * 0.22 : w * 0.78;
          const sunY = h * 0.16;
          const sunR = Math.min(w, h) * (primary === 'hot' ? 0.22 : 0.16);
          const night = atmosphere.isNight;

          if (night) {
            // Moon in the same celestial slot the sun uses during the day.
            const moonR = sunR * 0.7;
            const halo = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, moonR * 2.6);
            halo.addColorStop(0, 'rgba(210, 225, 255, 0.38)');
            halo.addColorStop(0.4, 'rgba(170, 195, 240, 0.14)');
            halo.addColorStop(1, 'rgba(140, 170, 220, 0)');
            ctx.fillStyle = halo;
            ctx.fillRect(sunX - moonR * 2.6, sunY - moonR * 2.6, moonR * 5.2, moonR * 5.2);

            const disc = ctx.createRadialGradient(
              sunX - moonR * 0.25,
              sunY - moonR * 0.2,
              moonR * 0.08,
              sunX,
              sunY,
              moonR
            );
            disc.addColorStop(0, 'rgba(245, 248, 255, 0.95)');
            disc.addColorStop(0.55, 'rgba(210, 222, 245, 0.88)');
            disc.addColorStop(1, 'rgba(150, 170, 210, 0.55)');
            ctx.beginPath();
            ctx.arc(sunX, sunY, moonR, 0, Math.PI * 2);
            ctx.fillStyle = disc;
            ctx.fill();

            // Soft terminator shade on the trailing edge
            ctx.beginPath();
            ctx.arc(sunX + moonR * 0.35, sunY - moonR * 0.05, moonR * 0.95, 0, Math.PI * 2);
            ctx.fillStyle = 'rgba(20, 30, 55, 0.35)';
            ctx.fill();

            // Redraw lit face clipped by the moon circle
            ctx.save();
            ctx.beginPath();
            ctx.arc(sunX, sunY, moonR, 0, Math.PI * 2);
            ctx.clip();
            ctx.beginPath();
            ctx.arc(sunX - moonR * 0.1, sunY, moonR * 0.92, 0, Math.PI * 2);
            const lit = ctx.createRadialGradient(
              sunX - moonR * 0.3,
              sunY - moonR * 0.2,
              0,
              sunX,
              sunY,
              moonR
            );
            lit.addColorStop(0, 'rgba(245, 248, 255, 0.9)');
            lit.addColorStop(0.65, 'rgba(215, 225, 245, 0.55)');
            lit.addColorStop(1, 'rgba(180, 195, 230, 0)');
            ctx.fillStyle = lit;
            ctx.fill();
            ctx.fillStyle = 'rgba(140, 160, 195, 0.2)';
            ctx.beginPath();
            ctx.arc(sunX - moonR * 0.28, sunY - moonR * 0.18, moonR * 0.14, 0, Math.PI * 2);
            ctx.arc(sunX + moonR * 0.08, sunY + moonR * 0.22, moonR * 0.1, 0, Math.PI * 2);
            ctx.arc(sunX - moonR * 0.08, sunY + moonR * 0.32, moonR * 0.07, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            const sun = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sunR);
            if (primary === 'cold') {
              sun.addColorStop(0, 'rgba(200, 220, 255, 0.55)');
              sun.addColorStop(0.45, 'rgba(160, 190, 230, 0.18)');
              sun.addColorStop(1, 'rgba(160, 190, 230, 0)');
            } else {
              sun.addColorStop(0, `rgba(255, 230, 160, ${0.55 + warmth * 0.2})`);
              sun.addColorStop(0.4, `rgba(255, 190, 100, ${0.2 + warmth * 0.12})`);
              sun.addColorStop(1, 'rgba(255, 180, 80, 0)');
            }
            ctx.fillStyle = sun;
            ctx.fillRect(sunX - sunR, sunY - sunR, sunR * 2, sunR * 2);

            ctx.save();
            ctx.globalAlpha = (full ? 0.1 : 0.075) + warmth * 0.05;
            ctx.translate(sunX, sunY);
            // Full circumference — previous code only swept ~¼ turn toward bottom-left
            const rayCount = full ? 14 : 10;
            const rayLen = Math.min(w, h) * (full ? 0.72 : 0.62);
            const wobble = now / 2200;
            for (let i = 0; i < rayCount; i++) {
              const ang = (i / rayCount) * Math.PI * 2 + Math.sin(wobble + i * 0.7) * 0.035;
              ctx.rotate(ang);
              const half = 10 + (i % 3) * 3;
              const ray = ctx.createLinearGradient(0, 0, 0, rayLen);
              ray.addColorStop(0, 'rgba(255, 235, 190, 0.55)');
              ray.addColorStop(0.45, 'rgba(255, 235, 190, 0.18)');
              ray.addColorStop(1, 'rgba(255, 235, 190, 0)');
              ctx.fillStyle = ray;
              ctx.beginPath();
              ctx.moveTo(0, sunR * 0.15);
              ctx.lineTo(-half, rayLen);
              ctx.lineTo(half, rayLen);
              ctx.closePath();
              ctx.fill();
              ctx.rotate(-ang);
            }
            ctx.restore();
          }
        }

        // Rain sheet wash so precip reads even before streaks land
        if (primary === 'rain' || primary === 'storm') {
          const sheetA = drizzle ? 0.03 + precip * 0.05 : 0.08 + precip * 0.1;
          const sheet = ctx.createLinearGradient(0, 0, 0, h);
          sheet.addColorStop(0, `rgba(120, 150, 180, ${sheetA})`);
          sheet.addColorStop(0.55, `rgba(80, 100, 120, ${sheetA * 0.55})`);
          sheet.addColorStop(1, 'rgba(40, 50, 60, 0)');
          ctx.fillStyle = sheet;
          ctx.fillRect(0, 0, w, h);
        }
      }

      drawClouds(w, h, now / 1000);

      if (primary === 'hot' && mode === 'immersive') {
        ctx.globalAlpha = 0.08 + warmth * 0.06;
        ctx.fillStyle = 'rgba(255, 180, 80, 0.35)';
        for (let i = 0; i < 5; i++) {
          const x = (Math.sin(now / 900 + i) * 0.5 + 0.5) * w;
          ctx.fillRect(x, 0, 18, h);
        }
        ctx.globalAlpha = 1;
      }

      const raining = primary === 'rain' || primary === 'storm';
      const stroke =
        primary === 'snow'
          ? 'rgba(240, 245, 255, 0.9)'
          : primary === 'storm'
            ? 'rgba(190, 210, 235, 0.85)'
            : primary === 'rain'
              ? isEdgeOnlyFxMode(mode)
                ? `rgba(210, 230, 250, ${drizzle ? 0.55 : 0.9})`
                : `rgba(200, 225, 250, ${drizzle ? 0.45 : full ? 0.88 : mode === 'hub' ? 0.78 : 0.72})`
              : `rgba(255, 230, 180, ${0.25 + warmth * 0.25})`;

      ctx.strokeStyle = stroke;
      ctx.fillStyle = stroke;
      ctx.lineWidth = raining ? (drizzle ? 1.05 : full ? 1.75 : 1.4) : 1.1;
      ctx.lineCap = 'round';

      for (const p of particles) {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.y > h + 20 || p.x < -40 || p.x > w + 40) {
          spawn(p, w, h, primary, wind, precip, mode);
          if (raining) {
            if (mode === 'hub') {
              // Mostly from above across full width; some enter from the left edge.
              if (Math.random() < 0.22) {
                p.x = -8 - Math.random() * 16;
                p.y = Math.random() * h * 0.85;
              } else {
                p.x = Math.random() * (w + 24) - 12;
                p.y = -10 - Math.random() * 40;
              }
            } else {
              p.y = -10 - Math.random() * 40;
            }
          } else {
            p.y = -10;
          }
        }
        if (p.len > 0) {
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          // Hub streaks stay near-vertical so tilt doesn't visually clear the left column.
          const tipX = mode === 'hub' ? p.x - p.vx * 0.35 : p.x - p.vx * 1.35;
          ctx.lineTo(tipX, p.y - p.len);
          ctx.stroke();
        } else {
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (primary === 'storm' && mode === 'immersive' && Math.random() < 0.008 * intensity) {
        ctx.fillStyle = `rgba(255, 255, 245, ${0.12 + Math.random() * 0.18})`;
        ctx.fillRect(0, 0, w, h);
      }
    };

    raf = requestAnimationFrame(tick);
    return () => {
      running = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [atmosphere, mode, paused, quality]);

  return (
    <div
      ref={wrapRef}
      className={`weather-fx weather-fx--${quality} weather-fx--${mode}${className ? ` ${className}` : ''}`}
      style={atmosphere.cssVars as CSSProperties}
      data-wx-primary={atmosphere.primary}
      data-wx-night={atmosphere.isNight ? '1' : '0'}
      data-wx-quality={quality}
      aria-hidden
    >
      <div className="weather-fx__sky" />
      <canvas ref={canvasRef} className="weather-fx__canvas" />
      <div className="weather-fx__grain" />
      <div className="weather-fx__rim" />
      <div className="weather-fx__sketch" />
    </div>
  );
}
