/**
 * PLANWEAVE — 3D Quantum Neural Singularity Loader
 * Real-time 60 FPS perspective-projected 3D neural sphere, dynamic synaptic
 * firing web, 3-axis gyroscopic comet rings, inward quantum particle vortex,
 * and supernova burst transition — zero dependencies, 0% CPU when hidden.
 */

(function () {
  let rafId = null;
  let canvas = null;
  let ctx = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let startTime = 0;
  let lastTime = 0;

  // Burst-out transition state
  let isBursting = false;
  let burstProgress = 0;
  let onBurstComplete = null;

  // ── 3D Sphere Nodes (Fibonacci lattice) ──
  const NODE_COUNT = 96;
  const sphereNodes = [];
  const sphereEdges = [];
  const firingPulses = []; // active synaptic light bolts traveling along 3D edges

  // ── Inward Quantum Vortex Particles ──
  const VORTEX_COUNT = 90;
  const vortexParticles = [];

  // ── 3D Gyroscopic Orbital Rings + Comet Satellites ──
  const ORBIT_RINGS = [
    { radius: 138, tiltX: 1.12, tiltY: 0.25, speed:  0.85, color: [56, 189, 248],  comets: 2 },
    { radius: 158, tiltX: -0.95, tiltY: 0.72, speed: -0.68, color: [168, 85, 247], comets: 2 },
    { radius: 178, tiltX: 0.42, tiltY: -1.18, speed:  0.52, color: [45, 212, 191], comets: 2 },
  ];
  const cometTrails = [];

  // ── Expanding Shockwaves ──
  const shockwaves = [];
  let nextShockwaveAt = 0;

  // ── Palette (electric cyan, plasma blue, ultraviolet, teal) ──
  const PALETTE = [
    [56, 189, 248],   // neon cyan
    [99, 102, 241],   // electric indigo
    [192, 132, 252],  // plasma violet
    [45, 212, 191],   // quantum teal
    [125, 211, 252],  // ice sky
  ];

  // ─── Initialize 3D Geometry Once ────────────────────────────────
  function initSceneData() {
    sphereNodes.length = 0;
    sphereEdges.length = 0;
    firingPulses.length = 0;
    vortexParticles.length = 0;
    cometTrails.length = 0;
    shockwaves.length = 0;

    const goldenRatio = (1 + Math.sqrt(5)) / 2;

    for (let i = 0; i < NODE_COUNT; i++) {
      const theta = (2 * Math.PI * i) / goldenRatio;
      const phi = Math.acos(1 - (2 * (i + 0.5)) / NODE_COUNT);
      const x = Math.sin(phi) * Math.cos(theta);
      const y = Math.sin(phi) * Math.sin(theta);
      const z = Math.cos(phi);
      const col = PALETTE[i % PALETTE.length];

      sphereNodes.push({
        bx: x, by: y, bz: z, // unit sphere base coords
        phase: Math.random() * Math.PI * 2,
        size: 1.4 + Math.random() * 1.6,
        color: col,
        energy: 0, // flashes when a synapse pulse hits
      });
    }

    // Precompute neighbor edges on the unit sphere (nearest-neighbor mesh)
    for (let i = 0; i < NODE_COUNT; i++) {
      for (let j = i + 1; j < NODE_COUNT; j++) {
        const dx = sphereNodes[i].bx - sphereNodes[j].bx;
        const dy = sphereNodes[i].by - sphereNodes[j].by;
        const dz = sphereNodes[i].bz - sphereNodes[j].bz;
        const dist = Math.hypot(dx, dy, dz);
        if (dist < 0.48) {
          sphereEdges.push({ a: i, b: j, dist });
        }
      }
    }

    // Seed inward quantum vortex particles
    for (let i = 0; i < VORTEX_COUNT; i++) {
      vortexParticles.push(spawnVortexParticle(true));
    }

    // Seed orbiting comet trails for each 3D gyroscopic ring
    ORBIT_RINGS.forEach((ring, rIdx) => {
      for (let c = 0; c < ring.comets; c++) {
        cometTrails.push({
          ringIdx: rIdx,
          angle: (c * Math.PI * 2) / ring.comets + rIdx * 0.9,
          speed: ring.speed * (1.55 + c * 0.2),
          history: [],
        });
      }
    });
  }

  function spawnVortexParticle(randomRadius = false) {
    const angle = Math.random() * Math.PI * 2;
    const radius = randomRadius ? 90 + Math.random() * 260 : 230 + Math.random() * 150;
    const col = PALETTE[Math.floor(Math.random() * PALETTE.length)];
    return {
      angle,
      radius,
      prevX: null,
      prevY: null,
      angularSpeed: (0.012 + Math.random() * 0.018) * (Math.random() < 0.5 ? 1 : -1),
      inwardSpeed: 0.75 + Math.random() * 1.45,
      size: 0.9 + Math.random() * 1.5,
      color: col,
      alpha: 0.35 + Math.random() * 0.65,
    };
  }

  // ─── 3D Rotation & Perspective Projection ───────────────────────
  function rotate3D(x, y, z, ax, ay, az) {
    // Rotate around X
    const cosX = Math.cos(ax), sinX = Math.sin(ax);
    const y1 = y * cosX - z * sinX;
    const z1 = y * sinX + z * cosX;

    // Rotate around Y
    const cosY = Math.cos(ay), sinY = Math.sin(ay);
    const x2 = x * cosY + z1 * sinY;
    const z2 = -x * sinY + z1 * cosY;

    // Rotate around Z
    const cosZ = Math.cos(az), sinZ = Math.sin(az);
    const x3 = x2 * cosZ - y1 * sinZ;
    const y3 = x2 * sinZ + y1 * cosZ;

    return { x: x3, y: y3, z: z2 };
  }

  function project(x, y, z, cx, cy, fov = 540) {
    const denom = Math.max(120, fov + z);
    const scale = fov / denom;
    return {
      sx: cx + x * scale,
      sy: cy + y * scale,
      scale,
      z,
    };
  }

  function resizeCanvas() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const newW = Math.round(rect.width);
    const newH = Math.round(rect.height);
    if (!newW || !newH) return;
    if (newW === width && newH === height) return;
    width = newW;
    height = newH;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // Reset motion trail history so trails never stretch across a layout resize
    vortexParticles.forEach(p => { p.prevX = null; p.prevY = null; });
    cometTrails.forEach(c => { c.history.length = 0; });
  }

  // ─── Main 60 FPS Render Loop ────────────────────────────────────
  function renderFrame(now) {
    if (!ctx) return;

    // Keep aspect ratio 1:1 even while CSS panel width transition is animating!
    resizeCanvas();
    if (!width || !height) {
      rafId = requestAnimationFrame(renderFrame);
      return;
    }

    if (!startTime) {
      startTime = now;
      lastTime = now;
      nextShockwaveAt = now + 450;
    }

    const dt = Math.min((now - lastTime) / 16.667, 2.5); // normalized to 60fps
    lastTime = now;
    const t = (now - startTime) * 0.001;

    // Handle smooth fade-out transition into the graph (no projection blowup)
    let burstScale = 1;
    let globalFade = 1;
    if (isBursting) {
      burstProgress += 0.08 * dt;
      if (burstProgress >= 1) {
        stopSingularityInternal();
        if (onBurstComplete) {
          const cb = onBurstComplete;
          onBurstComplete = null;
          cb();
        }
        return;
      }
      const easeOut = 1 - Math.pow(1 - burstProgress, 3);
      burstScale = 1 + easeOut * 0.22;
      globalFade = Math.max(0, 1 - Math.pow(burstProgress, 1.2));
    }

    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const responsiveScale = Math.min(1.15, Math.max(0.65, minDim / 520));
    const sphereRadius = 92 * responsiveScale * burstScale;

    // Clear canvas: pure black while active, transparent during supernova burst so graph emerges underneath!
    ctx.globalCompositeOperation = 'source-over';
    if (isBursting) {
      ctx.clearRect(0, 0, width, height);
    } else {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.save();
    ctx.globalAlpha = globalFade;
    ctx.globalCompositeOperation = 'lighter';

    // ── 1. Volumetric Deep Background Nebula Halo ──
    const bgGlow = ctx.createRadialGradient(cx, cy, 4, cx, cy, 240 * responsiveScale * burstScale);
    bgGlow.addColorStop(0,   'rgba(56, 189, 248, 0.24)');
    bgGlow.addColorStop(0.28,'rgba(99, 102, 241, 0.12)');
    bgGlow.addColorStop(0.6, 'rgba(168, 85, 247, 0.04)');
    bgGlow.addColorStop(1,   'rgba(0, 0, 0, 0)');
    ctx.fillStyle = bgGlow;
    ctx.beginPath();
    ctx.arc(cx, cy, 240 * responsiveScale * burstScale, 0, Math.PI * 2);
    ctx.fill();

    // ── 2. Inward Quantum Particle Vortex ──
    for (let i = 0; i < vortexParticles.length; i++) {
      const p = vortexParticles[i];
      const pullBoost = 1 + Math.max(0, (160 - p.radius) / 70);
      p.angle += p.angularSpeed * pullBoost * dt;
      p.radius -= p.inwardSpeed * pullBoost * dt * (isBursting ? -4.5 : 1);

      const px = cx + Math.cos(p.angle) * p.radius * responsiveScale;
      const py = cy + Math.sin(p.angle) * p.radius * responsiveScale;

      if (p.prevX !== null && p.radius > 16) {
        const edgeFade = Math.min(1, p.radius / 55) * Math.min(1, (340 - p.radius) / 100);
        const alpha = Math.max(0, p.alpha * edgeFade * 0.75);
        const [r, g, b] = p.color;
        ctx.strokeStyle = `rgba(${r},${g},${b},${alpha})`;
        ctx.lineWidth = p.size;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.prevX, p.prevY);
        ctx.lineTo(px, py);
        ctx.stroke();
      }

      p.prevX = px;
      p.prevY = py;

      if (!isBursting && p.radius < 14) {
        vortexParticles[i] = spawnVortexParticle(false);
      }
    }

    // ── 3. Expanding Quantum Shockwaves ──
    if (!isBursting && now >= nextShockwaveAt) {
      shockwaves.push({
        r: 22 * responsiveScale,
        maxR: 250 * responsiveScale,
        color: shockwaves.length % 2 === 0 ? [56, 189, 248] : [168, 85, 247],
      });
      nextShockwaveAt = now + 1500;
    }

    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const sw = shockwaves[i];
      sw.r += 2.4 * dt * responsiveScale;
      const prog = sw.r / sw.maxR;
      if (prog >= 1) {
        shockwaves.splice(i, 1);
        continue;
      }
      const alpha = Math.pow(1 - prog, 2) * 0.45;
      const [r, g, b] = sw.color;
      ctx.strokeStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.lineWidth = 2.2 * (1 - prog) + 0.4;
      ctx.beginPath();
      ctx.arc(cx, cy, sw.r, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── 4. 3-Axis Gyroscopic Orbital Rings + Luminous Comet Trails ──
    ORBIT_RINGS.forEach((ring, rIdx) => {
      const rr = ring.radius * responsiveScale * burstScale;
      const ax = ring.tiltX + Math.sin(t * 0.7 + rIdx) * 0.18;
      const ay = ring.tiltY + Math.cos(t * 0.6 + rIdx * 1.4) * 0.18;
      const az = t * ring.speed * 0.4;
      const [cr, cg, cb] = ring.color;

      // Draw segmented glowing 3D orbital ellipse
      const segs = 72;
      ctx.lineWidth = 1.15;
      for (let s = 0; s < segs; s++) {
        // Subtle dashed hi-tech rhythm
        if ((s % 9) > 6) continue;
        const a0 = (s / segs) * Math.PI * 2;
        const a1 = ((s + 1) / segs) * Math.PI * 2;

        const p0 = rotate3D(Math.cos(a0) * rr, Math.sin(a0) * rr, 0, ax, ay, az);
        const p1 = rotate3D(Math.cos(a1) * rr, Math.sin(a1) * rr, 0, ax, ay, az);
        const pr0 = project(p0.x, p0.y, p0.z, cx, cy);
        const pr1 = project(p1.x, p1.y, p1.z, cx, cy);

        const depthAlpha = Math.max(0.06, Math.min(0.42, (pr0.scale - 0.55) * 0.75));
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${depthAlpha})`;
        ctx.beginPath();
        ctx.moveTo(pr0.sx, pr0.sy);
        ctx.lineTo(pr1.sx, pr1.sy);
        ctx.stroke();
      }
    });

    // Update & render comet satellites racing along the 3D gyroscopic rings
    cometTrails.forEach((comet) => {
      const ring = ORBIT_RINGS[comet.ringIdx];
      const rr = ring.radius * responsiveScale * burstScale;
      const ax = ring.tiltX + Math.sin(t * 0.7 + comet.ringIdx) * 0.18;
      const ay = ring.tiltY + Math.cos(t * 0.6 + comet.ringIdx * 1.4) * 0.18;
      const az = t * ring.speed * 0.4;

      comet.angle += comet.speed * 0.032 * dt;
      const pos = rotate3D(Math.cos(comet.angle) * rr, Math.sin(comet.angle) * rr, 0, ax, ay, az);
      const pr = project(pos.x, pos.y, pos.z, cx, cy);

      comet.history.push({ sx: pr.sx, sy: pr.sy, scale: pr.scale });
      if (comet.history.length > 18) comet.history.shift();

      const [cr, cg, cb] = ring.color;
      for (let h = 1; h < comet.history.length; h++) {
        const frac = h / comet.history.length;
        const pt0 = comet.history[h - 1];
        const pt1 = comet.history[h];
        ctx.strokeStyle = `rgba(${cr},${cg},${cb},${frac * frac * 0.85})`;
        ctx.lineWidth = frac * 2.8 * pt1.scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(pt0.sx, pt0.sy);
        ctx.lineTo(pt1.sx, pt1.sy);
        ctx.stroke();
      }

      // Bright incandescent comet head
      const headGrad = ctx.createRadialGradient(pr.sx, pr.sy, 0, pr.sx, pr.sy, 7 * pr.scale);
      headGrad.addColorStop(0, 'rgba(255,255,255,1)');
      headGrad.addColorStop(0.4, `rgba(${cr},${cg},${cb},0.85)`);
      headGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = headGrad;
      ctx.beginPath();
      ctx.arc(pr.sx, pr.sy, 7 * pr.scale, 0, Math.PI * 2);
      ctx.fill();
    });

    // ── 5. Project 3D Morphing Fibonacci Neural Sphere ──
    const rotX = t * 0.48;
    const rotY = t * 0.72;
    const rotZ = Math.sin(t * 0.35) * 0.35;

    const projected = new Array(NODE_COUNT);
    for (let i = 0; i < NODE_COUNT; i++) {
      const n = sphereNodes[i];
      // Organic harmonic breathing wave across the 3D surface
      const wave = 1 + 0.09 * Math.sin(t * 2.8 + n.phase + n.by * 3.5);
      const r = sphereRadius * wave;
      const rot = rotate3D(n.bx * r, n.by * r, n.bz * r, rotX, rotY, rotZ);
      const pr = project(rot.x, rot.y, rot.z, cx, cy);
      n.energy *= Math.pow(0.92, dt);
      projected[i] = { ...pr, idx: i, node: n };
    }

    // Draw 3D synaptic mesh edges
    for (let e = 0; e < sphereEdges.length; e++) {
      const edge = sphereEdges[e];
      const pa = projected[edge.a];
      const pb = projected[edge.b];
      const avgScale = (pa.scale + pb.scale) * 0.5;
      const depth = Math.max(0.04, Math.min(0.42, (avgScale - 0.62) * 0.95));
      const energyBoost = (pa.node.energy + pb.node.energy) * 0.45;
      const alpha = Math.min(0.95, depth + energyBoost);

      const [r, g, b] = pa.node.color;
      ctx.strokeStyle = `rgba(${r},${g},${b},${alpha})`;
      ctx.lineWidth = (0.7 + energyBoost * 1.6) * avgScale;
      ctx.beginPath();
      ctx.moveTo(pa.sx, pa.sy);
      ctx.lineTo(pb.sx, pb.sy);
      ctx.stroke();
    }

    // Randomly trigger high-voltage synaptic pulses racing across the 3D sphere!
    if (!isBursting && firingPulses.length < 14 && Math.random() < 0.35 * dt) {
      const edge = sphereEdges[Math.floor(Math.random() * sphereEdges.length)];
      if (edge) {
        const flip = Math.random() < 0.5;
        firingPulses.push({
          from: flip ? edge.a : edge.b,
          to: flip ? edge.b : edge.a,
          p: 0,
          speed: 0.055 + Math.random() * 0.05,
          color: PALETTE[Math.floor(Math.random() * PALETTE.length)],
        });
      }
    }

    for (let i = firingPulses.length - 1; i >= 0; i--) {
      const fp = firingPulses[i];
      fp.p += fp.speed * dt;
      if (fp.p >= 1) {
        sphereNodes[fp.to].energy = 1.0; // energize destination neuron!
        firingPulses.splice(i, 1);
        continue;
      }
      const pa = projected[fp.from];
      const pb = projected[fp.to];
      const px = pa.sx + (pb.sx - pa.sx) * fp.p;
      const py = pa.sy + (pb.sy - pa.sy) * fp.p;
      const sc = pa.scale + (pb.scale - pa.scale) * fp.p;
      const [r, g, b] = fp.color;

      // Glowing spark bolt
      const boltGrad = ctx.createRadialGradient(px, py, 0, px, py, 6.5 * sc);
      boltGrad.addColorStop(0, 'rgba(255,255,255,1)');
      boltGrad.addColorStop(0.35, `rgba(${r},${g},${b},0.9)`);
      boltGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = boltGrad;
      ctx.beginPath();
      ctx.arc(px, py, 6.5 * sc, 0, Math.PI * 2);
      ctx.fill();
    }

    // ── 6. Volumetric Plasma Singularity Core (Inside the 3D Sphere) ──
    const corePulse = 1 + 0.14 * Math.sin(t * 4.2);
    const coreR = 34 * responsiveScale * corePulse * burstScale;
    const coreGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
    coreGrad.addColorStop(0,    'rgba(255, 255, 255, 0.98)');
    coreGrad.addColorStop(0.22, 'rgba(125, 211, 252, 0.85)');
    coreGrad.addColorStop(0.52, 'rgba(99, 102, 241, 0.35)');
    coreGrad.addColorStop(1,    'rgba(0, 0, 0, 0)');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // Supernova flash ring when bursting out into the graph
    if (isBursting) {
      const flashR = burstProgress * 320 * responsiveScale;
      ctx.strokeStyle = `rgba(186, 230, 253, ${(1 - burstProgress) * 0.9})`;
      ctx.lineWidth = 4 * (1 - burstProgress) + 1;
      ctx.beginPath();
      ctx.arc(cx, cy, flashR, 0, Math.PI * 2);
      ctx.stroke();
    }

    // ── 7. Render Depth-Sorted 3D Sphere Nodes ──
    projected.sort((a, b) => b.z - a.z);
    for (let i = 0; i < projected.length; i++) {
      const pt = projected[i];
      const n = pt.node;
      const depthAlpha = Math.max(0.18, Math.min(1, (pt.scale - 0.55) * 1.55));
      const rad = (n.size + n.energy * 2.2) * pt.scale * responsiveScale;
      const [r, g, b] = n.color;

      // Soft bloom halo around front/energized neurons
      if (pt.scale > 0.92 || n.energy > 0.25) {
        const haloR = rad * (3.2 + n.energy * 1.5);
        const halo = ctx.createRadialGradient(pt.sx, pt.sy, 0, pt.sx, pt.sy, haloR);
        halo.addColorStop(0, `rgba(255,255,255,${Math.min(1, depthAlpha * 0.9)})`);
        halo.addColorStop(0.35, `rgba(${r},${g},${b},${depthAlpha * 0.65})`);
        halo.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, haloR, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillStyle = `rgba(${r},${g},${b},${depthAlpha})`;
        ctx.beginPath();
        ctx.arc(pt.sx, pt.sy, rad, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
    rafId = requestAnimationFrame(renderFrame);
  }

  function stopSingularityInternal() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    isBursting = false;
    burstProgress = 0;
    if (ctx && canvas) {
      ctx.clearRect(0, 0, width, height);
    }
    window.removeEventListener('resize', resizeCanvas);
  }

  // ─── Public API ─────────────────────────────────────────────────
  window.startSingularityLoader = function () {
    // Already actively running — don't reset or flicker!
    if (rafId && !isBursting) return;

    canvas = document.getElementById('singularity-canvas');
    if (!canvas) return;
    ctx = canvas.getContext('2d');
    if (!ctx) return;

    isBursting = false;
    burstProgress = 0;
    onBurstComplete = null;
    startTime = 0;
    width = 0;
    height = 0;

    resizeCanvas();
    window.removeEventListener('resize', resizeCanvas);
    window.addEventListener('resize', resizeCanvas);

    if (!sphereNodes.length) {
      initSceneData();
    } else {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
      shockwaves.length = 0;
      firingPulses.length = 0;
      vortexParticles.forEach(p => { p.prevX = null; p.prevY = null; });
      cometTrails.forEach(c => { c.history.length = 0; });
    }

    if (!rafId) {
      rafId = requestAnimationFrame(renderFrame);
    }
  };

  window.burstAndStopSingularity = function (callback) {
    if (!rafId) {
      if (callback) callback();
      return;
    }
    isBursting = true;
    burstProgress = 0;
    onBurstComplete = callback || null;
  };

  window.stopSingularityImmediate = function () {
    stopSingularityInternal();
    onBurstComplete = null;
  };
})();
