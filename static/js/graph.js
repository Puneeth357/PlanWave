/**
 * PLANWEAVE — Hi-Tech Cinematic Static-Layout Graph Engine
 * Pre-computes optimal node positions offline (ZERO moving/bouncing physics),
 * then draws circles one-by-one (360° SVG stroke trace + neon bloom) and
 * connects lines one-by-one (laser beam trace + traveling photon spark + impact flash).
 */

// ─── Node type color map (vibrant hi-tech neon palette) ───────────
const NODE_COLORS = {
  goal:        '#38BDF8',
  action:      '#34D399',
  constraint:  '#FBBF24',
  risk:        '#F87171',
  stakeholder: '#C084FC',
  dependency:  '#2DD4BF',
  assumption:  '#FDE047',
  resource:    '#FB923C',
  concept:     '#94A3B8',
};

const ISSUE_COLORS = {
  contradiction:        '#FF4D6D',
  missing_component:    '#FBBF24',
  hidden_dependency:    '#FDE047',
  assumption:           '#38BDF8',
  risk:                 '#F87171',
  important_connection: '#2DD4BF',
};

const ISSUE_ICONS = {
  contradiction:        '🔴',
  missing_component:    '🟠',
  hidden_dependency:    '🟡',
  assumption:           '🔵',
  risk:                 '⚠️',
  important_connection: '🔗',
};

// ─── Graph state ───────────────────────────────────────────────────
let graphState = {
  nodes: [],
  edges: [],
  issues: [],
};

let svgRoot = null;
let gMain = null;
let effectLayer = null;
let linkLayer = null;
let nodeLayer = null;
let zoomBehavior = null;
let simulation = null;

let activeFilter = 'all';
let searchQuery = '';
let selectedNodeId = null;
let tooltipEl = null;

// Animation lifecycle tracking (so Replay / Clear / new analysis never overlap)
let animationRunId = 0;
let animationTimers = [];
let pulseInterval = null;
let currentResolvedEdges = [];

function clearAnimationTimers() {
  animationRunId += 1;
  animationTimers.forEach(t => clearTimeout(t));
  animationTimers = [];
  if (pulseInterval) {
    clearInterval(pulseInterval);
    pulseInterval = null;
  }
  if (simulation) {
    simulation.stop();
  }
}

function scheduleCinematic(fn, delayMs, runId) {
  const id = setTimeout(() => {
    if (runId !== animationRunId) return;
    fn();
  }, delayMs);
  animationTimers.push(id);
  return id;
}

// ─── 3D Quantum Singularity Loader Controls ───────────────────────
function showCinematicLoader() {
  const loader = document.getElementById('cinematic-loader');
  if (loader) {
    loader.classList.remove('hidden', 'fade-out');
  }
  if (typeof window.startSingularityLoader === 'function') {
    requestAnimationFrame(() => window.startSingularityLoader());
  }
}

function hideCinematicLoader(immediate = false) {
  const loader = document.getElementById('cinematic-loader');
  if (!loader || loader.classList.contains('hidden')) return;

  if (immediate || typeof window.burstAndStopSingularity !== 'function') {
    if (typeof window.stopSingularityImmediate === 'function') {
      window.stopSingularityImmediate();
    }
    loader.classList.add('hidden');
    loader.classList.remove('fade-out');
    return;
  }

  // Trigger dramatic supernova burst directly into the graph build!
  loader.classList.add('fade-out');
  window.burstAndStopSingularity(() => {
    loader.classList.add('hidden');
    loader.classList.remove('fade-out');
  });
}

// ─── Initialize SVG & Hi-Tech Glow Filters ────────────────────────
function initGraph() {
  clearAnimationTimers();

  const svg = d3.select('#graph-svg');
  svg.selectAll('*').remove();

  const defs = svg.append('defs');

  // Soft neon bloom for circles & tech rings
  const neonGlow = defs.append('filter')
    .attr('id', 'neon-glow')
    .attr('x', '-60%').attr('y', '-60%')
    .attr('width', '220%').attr('height', '220%');
  neonGlow.append('feGaussianBlur')
    .attr('stdDeviation', '3.5')
    .attr('result', 'blur');
  const neonMerge = neonGlow.append('feMerge');
  neonMerge.append('feMergeNode').attr('in', 'blur');
  neonMerge.append('feMergeNode').attr('in', 'SourceGraphic');

  // Intense laser glow for drawing lines & photon sparks
  const laserGlow = defs.append('filter')
    .attr('id', 'laser-glow')
    .attr('x', '-80%').attr('y', '-80%')
    .attr('width', '260%').attr('height', '260%');
  laserGlow.append('feGaussianBlur')
    .attr('stdDeviation', '4.5')
    .attr('result', 'blur1');
  laserGlow.append('feGaussianBlur')
    .attr('stdDeviation', '1.8')
    .attr('result', 'blur2');
  const laserMerge = laserGlow.append('feMerge');
  laserMerge.append('feMergeNode').attr('in', 'blur1');
  laserMerge.append('feMergeNode').attr('in', 'blur2');
  laserMerge.append('feMergeNode').attr('in', 'SourceGraphic');

  // Subtle arrowhead marker for settled lines
  defs.append('marker')
    .attr('id', 'arrow')
    .attr('viewBox', '0 -4 8 8')
    .attr('refX', 7)
    .attr('refY', 0)
    .attr('markerWidth', 5.5)
    .attr('markerHeight', 5.5)
    .attr('orient', 'auto')
    .append('path')
      .attr('d', 'M0,-3.2L7.5,0L0,3.2Z')
      .attr('fill', 'rgba(100, 195, 255, 0.55)');

  // Bright cyan arrowhead for highlighted lines
  defs.append('marker')
    .attr('id', 'arrow-active')
    .attr('viewBox', '0 -4 8 8')
    .attr('refX', 7)
    .attr('refY', 0)
    .attr('markerWidth', 6.5)
    .attr('markerHeight', 6.5)
    .attr('orient', 'auto')
    .append('path')
      .attr('d', 'M0,-3.5L8,0L0,3.5Z')
      .attr('fill', '#38BDF8');

  // Zoom & pan (smooth manual camera)
  zoomBehavior = d3.zoom()
    .scaleExtent([0.2, 3.5])
    .on('zoom', (event) => {
      gMain.attr('transform', event.transform);
    });

  svg.call(zoomBehavior);
  svg.on('dblclick.zoom', null);
  svg.on('dblclick', () => resetZoom());

  // Prevent Android/iOS long-press Copy/Select popup while dragging graph nodes
  svg.on('contextmenu', (event) => event.preventDefault());

  // Click empty space to clear selection
  svg.on('click', () => {
    selectedNodeId = null;
    if (nodeLayer) nodeLayer.selectAll('.node-group').classed('selected', false);
  });

  // Ordered SVG layers
  gMain       = svg.append('g').attr('class', 'g-main');
  linkLayer   = gMain.append('g').attr('class', 'link-layer');
  effectLayer = gMain.append('g').attr('class', 'effect-layer');
  nodeLayer   = gMain.append('g').attr('class', 'node-layer');

  svgRoot = svg;

  // Tooltip element
  if (!tooltipEl) {
    tooltipEl = document.createElement('div');
    tooltipEl.className = 'graph-tooltip';
    document.body.appendChild(tooltipEl);
  }
}

// ─── Geometry & Style Helpers ─────────────────────────────────────
function nodeRadius(d) {
  const base = 7;
  const scale = (d.importance || 0.5) * 8;
  return Math.round(base + scale);
}

function nodeColor(type) {
  return NODE_COLORS[type] || NODE_COLORS.concept;
}

// Compute exact trimmed line endpoints between outer rims of two circles
function getEdgeEndpoints(src, tgt) {
  const dx = (tgt.x || 0) - (src.x || 0);
  const dy = (tgt.y || 0) - (src.y || 0);
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;

  const r1 = nodeRadius(src) + 5;
  const r2 = nodeRadius(tgt) + 9; // extra room for arrowhead

  if (dist <= r1 + r2 + 4) {
    return { x1: src.x, y1: src.y, x2: tgt.x, y2: tgt.y, length: dist };
  }
  const x1 = src.x + ux * r1;
  const y1 = src.y + uy * r1;
  const x2 = tgt.x - ux * r2;
  const y2 = tgt.y - uy * r2;
  return { x1, y1, x2, y2, length: Math.hypot(x2 - x1, y2 - y1) };
}

// ─── Offline Static Layout Solver (NO Live Physics Movement!) ─────
function computeStaticLayout(nodes, edges, W, H, lockExisting = false) {
  if (!nodes.length) return;

  // Initialize deterministic golden-angle spiral positions for nodes without coords
  const cx = W / 2;
  const cy = H / 2;
  const goldenAngle = Math.PI * (3 - Math.sqrt(5));

  nodes.forEach((n, i) => {
    if (lockExisting && typeof n.x === 'number' && typeof n.y === 'number') {
      n.fx = n.x;
      n.fy = n.y;
    } else if (typeof n.x !== 'number' || typeof n.y !== 'number' || !lockExisting) {
      const r = 65 + Math.sqrt(i + 1) * 52;
      const theta = i * goldenAngle;
      n.x = cx + Math.cos(theta) * r;
      n.y = cy + Math.sin(theta) * r;
      delete n.fx;
      delete n.fy;
    }
  });

  // Build temp edge copies for offline solver
  const nodeIds = new Set(nodes.map(n => n.id));
  const simEdges = edges
    .map(e => ({
      source: typeof e.source === 'object' ? e.source.id : e.source,
      target: typeof e.target === 'object' ? e.target.id : e.target,
      strength: e.strength || 0.75
    }))
    .filter(e => nodeIds.has(e.source) && nodeIds.has(e.target) && e.source !== e.target);

  // Run force layout strictly OFFLINE (never rendered mid-motion!)
  const sim = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(simEdges)
      .id(d => d.id)
      .distance(d => 165 + (1 - (d.strength || 0.7)) * 75)
      .strength(0.5)
    )
    .force('charge', d3.forceManyBody()
      .strength(-780)
      .distanceMax(650)
    )
    .force('center', d3.forceCenter(cx, cy))
    .force('x', d3.forceX(cx).strength(0.04))
    .force('y', d3.forceY(cy).strength(0.05))
    .force('collision', d3.forceCollide().radius(d => nodeRadius(d) + 48).iterations(4))
    .stop();

  for (let i = 0; i < 360; i++) {
    sim.tick();
  }

  // Unlock temporary fx/fy after solving
  nodes.forEach(n => {
    delete n.fx;
    delete n.fy;
    n.x = Math.round(n.x * 10) / 10;
    n.y = Math.round(n.y * 10) / 10;
  });
}

// ─── Auto-Fit Camera to Static Graph Bounds ───────────────────────
function fitGraphToViewport(nodes, duration = 0) {
  if (!svgRoot || !nodes || !nodes.length) return;

  const wrapper = document.getElementById('graph-canvas-wrapper');
  const W = wrapper.clientWidth || 800;
  const H = wrapper.clientHeight || 600;

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  nodes.forEach(n => {
    const pad = nodeRadius(n) + 46;
    if (n.x - pad < minX) minX = n.x - pad;
    if (n.x + pad > maxX) maxX = n.x + pad;
    if (n.y - pad < minY) minY = n.y - pad;
    if (n.y + pad > maxY) maxY = n.y + pad;
  });

  const graphW = Math.max(maxX - minX, 120);
  const graphH = Math.max(maxY - minY, 120);

  // Leave subtle margin around edges + bottom stats bar
  const padX = 70;
  const padY = 75;
  const scale = Math.min((W - padX * 2) / graphW, (H - padY * 2) / graphH, 1.25);
  const clampedScale = Math.max(0.35, scale);

  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const tx = W / 2 - midX * clampedScale;
  const ty = H / 2 - midY * clampedScale - 8;

  const transform = d3.zoomIdentity.translate(tx, ty).scale(clampedScale);
  if (duration > 0) {
    svgRoot.transition().duration(duration).ease(d3.easeCubicInOut)
      .call(zoomBehavior.transform, transform);
  } else {
    svgRoot.call(zoomBehavior.transform, transform);
  }
}

// ─── Cinematic Visual Effects ─────────────────────────────────────
function spawnSonarRipple(x, y, startR, endR, color, duration = 700) {
  if (!effectLayer) return;
  effectLayer.append('circle')
    .attr('cx', x)
    .attr('cy', y)
    .attr('r', startR)
    .attr('fill', 'none')
    .attr('stroke', color)
    .attr('stroke-width', 2)
    .attr('opacity', 0.9)
    .attr('filter', 'url(#neon-glow)')
    .transition()
    .duration(duration)
    .ease(d3.easeCubicOut)
    .attr('r', endR)
    .attr('stroke-width', 0.4)
    .attr('opacity', 0)
    .remove();
}

function spawnTargetCrosshair(x, y, r, color) {
  if (!effectLayer) return;
  const g = effectLayer.append('g')
    .attr('transform', `translate(${x},${y})`)
    .attr('opacity', 0.95);

  const inner = r + 5;
  const outer = r + 15;
  const ticks = [
    [0, -outer, 0, -inner],
    [0, inner, 0, outer],
    [-outer, 0, -inner, 0],
    [inner, 0, outer, 0],
  ];
  ticks.forEach(([x1, y1, x2, y2]) => {
    g.append('line')
      .attr('x1', x1).attr('y1', y1)
      .attr('x2', x2).attr('y2', y2)
      .attr('stroke', color)
      .attr('stroke-width', 1.4)
      .attr('stroke-linecap', 'round');
  });

  g.transition()
    .duration(520)
    .ease(d3.easeCubicOut)
    .attr('transform', `translate(${x},${y}) scale(1.25) rotate(22)`)
    .attr('opacity', 0)
    .remove();
}

// ─── Create a Single Node SVG Group (Sleek Minimal Neon) ──────────
function createNodeElement(d, animateDraw) {
  const r = nodeRadius(d);
  const color = nodeColor(d.type);
  const circ = 2 * Math.PI * r;

  const g = nodeLayer.append('g')
    .datum(d)
    .attr('class', 'node-group')
    .attr('id', `node-g-${d.id}`)
    .attr('transform', `translate(${d.x},${d.y})`)
    .call(
      d3.drag()
        .on('start', dragStart)
        .on('drag', dragging)
        .on('end', dragEnd)
    )
    .on('click', (event, node) => {
      event.stopPropagation();
      selectNode(node);
    })
    .on('mouseover', (event, node) => {
      highlightConnections(node);
      showTooltip(event, node);
    })
    .on('mousemove', (event) => moveTooltip(event))
    .on('mouseout', () => {
      unhighlightConnections();
      hideTooltip();
    });

  // 1. Subtle issue indicator ring (only visible when node has an issue)
  g.append('circle')
    .attr('class', 'issue-ring')
    .attr('r', r + 4.5)
    .attr('fill', 'none')
    .attr('stroke', 'none')
    .attr('opacity', 0);

  // 2. Clean glowing circle fill
  g.append('circle')
    .attr('class', 'node-core-aura')
    .attr('r', r)
    .attr('fill', color)
    .attr('fill-opacity', animateDraw ? 0 : 0.85);

  // 3. Crisp outer perimeter (draws 0° → 360° during animation)
  g.append('circle')
    .attr('class', 'node-circle')
    .attr('r', r)
    .attr('fill', 'none')
    .attr('stroke', color)
    .attr('stroke-width', 2)
    .attr('transform', 'rotate(-90)')
    .attr('filter', 'url(#neon-glow)')
    .attr('stroke-dasharray', circ)
    .attr('stroke-dashoffset', animateDraw ? circ : 0);

  // 4. Crisp monospace label (full text, never truncated)
  const fullLabel = d.label || d.id;

  g.append('text')
    .attr('class', 'node-label')
    .attr('y', r + 15)
    .attr('opacity', animateDraw ? 0 : 1)
    .text(fullLabel);

  return g;
}

// ─── Animate Drawing ONE Circle (0° → 360° Sleek Trace) ───────────
function animateCircleDraw(nodeG, d) {
  const r = nodeRadius(d);
  const color = nodeColor(d.type);

  // Soft expanding sonar wave
  spawnSonarRipple(d.x, d.y, Math.max(3, r * 0.4), r + 22, color, 620);

  // Trace the circle perimeter 0° → 360°
  nodeG.select('.node-circle')
    .transition()
    .duration(440)
    .ease(d3.easeCubicInOut)
    .attr('stroke-dashoffset', 0);

  // Smoothly fill the circle
  nodeG.select('.node-core-aura')
    .transition()
    .delay(180)
    .duration(320)
    .ease(d3.easeCubicOut)
    .attr('fill-opacity', 0.85);

  // Reveal label cleanly
  nodeG.select('.node-label')
    .attr('y', r + 20)
    .transition()
    .delay(240)
    .duration(280)
    .ease(d3.easeCubicOut)
    .attr('y', r + 15)
    .attr('opacity', 1);
}

// ─── Create & Animate ONE Connecting Line (Source → Target Laser) ─
function createAndAnimateEdge(edgeObj, animateDraw) {
  const src = edgeObj.sourceNode;
  const tgt = edgeObj.targetNode;
  const pts = getEdgeEndpoints(src, tgt);
  const beamColor = nodeColor(src.type);
  const isStrong = (edgeObj.strength || 0.7) > 0.75;

  const g = linkLayer.append('g')
    .datum(edgeObj)
    .attr('class', 'link-group');

  g.append('title').text(
    `${edgeObj.relation || 'relates to'}${edgeObj.description ? ': ' + edgeObj.description : ''}`
  );

  const line = g.append('line')
    .attr('class', isStrong ? 'link-line strong' : 'link-line')
    .attr('x1', pts.x1)
    .attr('y1', pts.y1)
    .attr('x2', animateDraw ? pts.x1 : pts.x2)
    .attr('y2', animateDraw ? pts.y1 : pts.y2)
    .attr('stroke-width', Math.max(1.3, (edgeObj.strength || 0.7) * 2.2));

  if (!animateDraw) {
    line.attr('marker-end', 'url(#arrow)');
    return g;
  }

  // Intense bright laser trace while drawing from source → target
  line
    .attr('stroke', beamColor)
    .attr('stroke-opacity', 0.95)
    .attr('filter', 'url(#laser-glow)')
    .transition()
    .duration(380)
    .ease(d3.easeCubicInOut)
    .attr('x2', pts.x2)
    .attr('y2', pts.y2)
    .on('end', function() {
      // Lock arrowhead & settle to sleek luminous filament
      d3.select(this)
        .attr('marker-end', 'url(#arrow)')
        .transition()
        .duration(350)
        .attr('stroke', null)
        .attr('stroke-opacity', null)
        .attr('filter', null);

      // Impact flash ring at the target circle when the beam lands!
      spawnSonarRipple(tgt.x, tgt.y, nodeRadius(tgt), nodeRadius(tgt) + 18, beamColor, 460);
    });

  // Traveling glowing photon spark racing along the laser tip
  effectLayer.append('circle')
    .attr('cx', pts.x1)
    .attr('cy', pts.y1)
    .attr('r', 3.4)
    .attr('fill', '#FFFFFF')
    .attr('stroke', beamColor)
    .attr('stroke-width', 1.8)
    .attr('filter', 'url(#laser-glow)')
    .transition()
    .duration(380)
    .ease(d3.easeCubicInOut)
    .attr('cx', pts.x2)
    .attr('cy', pts.y2)
    .transition()
    .duration(140)
    .attr('r', 0)
    .attr('opacity', 0)
    .remove();

  return g;
}

// ─── Subtle Ambient Fiber-Optic Data Pulses (Nodes Stay 100% Still)
function startAmbientDataPulses(runId) {
  if (pulseInterval) clearInterval(pulseInterval);
  if (!currentResolvedEdges.length) return;

  pulseInterval = setInterval(() => {
    if (runId !== animationRunId || !effectLayer || document.hidden) return;
    if (!currentResolvedEdges.length) return;

    // Pick 1 random visible edge and send a subtle glowing data packet
    const visibleIds = new Set(getVisibleNodes().map(n => n.id));
    const candidates = currentResolvedEdges.filter(
      e => visibleIds.has(e.sourceNode.id) && visibleIds.has(e.targetNode.id)
    );
    if (!candidates.length) return;

    const edge = candidates[Math.floor(Math.random() * candidates.length)];
    const pts = getEdgeEndpoints(edge.sourceNode, edge.targetNode);
    const color = nodeColor(edge.sourceNode.type);

    effectLayer.append('circle')
      .attr('class', 'data-pulse')
      .attr('cx', pts.x1)
      .attr('cy', pts.y1)
      .attr('r', 2.4)
      .attr('fill', '#E0F7FF')
      .attr('stroke', color)
      .attr('stroke-width', 1.2)
      .attr('opacity', 0.85)
      .attr('filter', 'url(#neon-glow)')
      .transition()
      .duration(950)
      .ease(d3.easeLinear)
      .attr('cx', pts.x2)
      .attr('cy', pts.y2)
      .attr('opacity', 0)
      .remove();
  }, 650);
}

// ─── Apply Issue Halos Without Moving Anything ────────────────────
function applyIssuesOverlay(animate = true) {
  if (!nodeLayer) return;

  const nodeIssues = {};
  graphState.issues.forEach(issue => {
    (issue.affected_nodes || []).forEach(nid => {
      if (!nodeIssues[nid]) nodeIssues[nid] = [];
      nodeIssues[nid].push(issue);
    });
  });

  nodeLayer.selectAll('.node-group').each(function(d, idx) {
    const issues = nodeIssues[d.id];
    const ring = d3.select(this).select('.issue-ring');
    if (!issues || !issues.length) {
      ring.attr('stroke', 'none').attr('opacity', 0);
      return;
    }

    const color = ISSUE_COLORS[issues[0].type] || '#FBBF24';
    ring.attr('stroke', color);

    if (animate) {
      ring.attr('opacity', 0)
        .transition()
        .delay(idx * 65)
        .duration(450)
        .attr('opacity', 0.9);
    } else {
      ring.attr('opacity', 0.9);
    }
  });

  updateStats();
}

// ─── Main Choreographed Cinematic Build (Circles → Lines → Issues) ─
function renderGraph(animate = true, recomputeLayout = true) {
  if (!svgRoot) initGraph();
  clearAnimationTimers();
  const runId = animationRunId;

  hideCinematicLoader();

  const wrapper = document.getElementById('graph-canvas-wrapper');
  const W = wrapper.clientWidth || 800;
  const H = wrapper.clientHeight || 600;

  const nodes = graphState.nodes;
  if (!nodes.length) {
    linkLayer.selectAll('*').remove();
    effectLayer.selectAll('*').remove();
    nodeLayer.selectAll('*').remove();
    updateStats();
    return;
  }

  // 1. Pre-compute rock-steady static coordinates offline (ZERO wobbling!)
  if (recomputeLayout || nodes.some(n => typeof n.x !== 'number' || typeof n.y !== 'number')) {
    computeStaticLayout(nodes, graphState.edges, W, H, false);
  }

  // Build resolved edges map
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  const seenEdge = new Set();
  currentResolvedEdges = [];
  graphState.edges.forEach(e => {
    const sId = typeof e.source === 'object' ? e.source.id : e.source;
    const tId = typeof e.target === 'object' ? e.target.id : e.target;
    const src = nodeMap.get(sId);
    const tgt = nodeMap.get(tId);
    const key = `${sId}--${tId}--${e.relation || ''}`;
    if (src && tgt && sId !== tId && !seenEdge.has(key)) {
      seenEdge.add(key);
      currentResolvedEdges.push({
        source: sId,
        target: tId,
        sourceNode: src,
        targetNode: tgt,
        relation: e.relation || '',
        strength: e.strength || 0.75,
        description: e.description || ''
      });
    }
  });

  // Clear SVG layers cleanly
  linkLayer.selectAll('*').remove();
  effectLayer.selectAll('*').remove();
  nodeLayer.selectAll('*').remove();

  // Fit viewport immediately so camera frames the entire blueprint before drawing begins
  fitGraphToViewport(nodes, 0);

  // Order nodes cinematically: goals / highest-importance core hubs first!
  const orderedNodes = [...nodes].sort((a, b) => {
    const aGoal = a.type === 'goal' ? 1 : 0;
    const bGoal = b.type === 'goal' ? 1 : 0;
    if (aGoal !== bGoal) return bGoal - aGoal;
    return (b.importance || 0.5) - (a.importance || 0.5);
  });

  // Order edges so connections from primary hubs fire first
  const orderIndex = new Map(orderedNodes.map((n, i) => [n.id, i]));
  const orderedEdges = [...currentResolvedEdges].sort((a, b) => {
    const ai = Math.min(orderIndex.get(a.source) ?? 99, orderIndex.get(a.target) ?? 99);
    const bi = Math.min(orderIndex.get(b.source) ?? 99, orderIndex.get(b.target) ?? 99);
    return ai - bi;
  });

  if (!animate) {
    orderedNodes.forEach(d => createNodeElement(d, false));
    orderedEdges.forEach(e => createAndAnimateEdge(e, false));
    applyIssuesOverlay(false);
    applyFilterVisibility();
    initInteractiveSimulation(nodes, currentResolvedEdges, W, H);
    startAmbientDataPulses(runId);
    updateStats();
    return;
  }

  // ── PHASE 1: Draw every circle ONE BY ONE (0° → 360° laser trace) ──
  const nodeStepMs = orderedNodes.length > 14 ? 140 : 200;
  const nodeGroups = new Map();

  orderedNodes.forEach((d, idx) => {
    scheduleCinematic(() => {
      const g = createNodeElement(d, true);
      nodeGroups.set(d.id, g);
      animateCircleDraw(g, d);
    }, idx * nodeStepMs, runId);
  });

  // ── PHASE 2: Shoot & connect every line ONE BY ONE ─────────────────
  const phase2Start = orderedNodes.length * nodeStepMs + 340;
  const edgeStepMs = orderedEdges.length > 22 ? 85 : 120;

  orderedEdges.forEach((edgeObj, idx) => {
    scheduleCinematic(() => {
      createAndAnimateEdge(edgeObj, true);
    }, phase2Start + idx * edgeStepMs, runId);
  });

  // ── PHASE 3: Lock-on issue rings, enable live stretch physics & pulses ─
  const phase3Start = phase2Start + orderedEdges.length * edgeStepMs + 420;
  scheduleCinematic(() => {
    if (graphState.issues.length) {
      applyIssuesOverlay(true);
    }
    applyFilterVisibility();
    initInteractiveSimulation(nodes, currentResolvedEdges, W, H);
    startAmbientDataPulses(runId);
  }, phase3Start, runId);

  updateStats();
}

// ─── Live Interactive Force Simulation (Stretch & Play!) ──────────
function initInteractiveSimulation(nodes, edges, W, H) {
  if (simulation) simulation.stop();

  simulation = d3.forceSimulation(nodes)
    .force('link', d3.forceLink(edges)
      .id(d => d.id)
      .distance(d => 165 + (1 - (d.strength || 0.7)) * 75)
      .strength(0.5)
    )
    .force('charge', d3.forceManyBody()
      .strength(-780)
      .distanceMax(650)
    )
    .force('center', d3.forceCenter(W / 2, H / 2))
    .force('x', d3.forceX(W / 2).strength(0.04))
    .force('y', d3.forceY(H / 2).strength(0.05))
    .force('collision', d3.forceCollide().radius(d => nodeRadius(d) + 48))
    .alphaDecay(0.035)
    .velocityDecay(0.35)
    .alpha(0) // Start settled at static coords; wakes up when you drag/stretch!
    .on('tick', () => {
      if (nodeLayer) {
        nodeLayer.selectAll('.node-group')
          .attr('transform', d => `translate(${d.x ?? 0},${d.y ?? 0})`);
      }
      if (linkLayer) {
        linkLayer.selectAll('.link-group').each(function(e) {
          const pts = getEdgeEndpoints(e.sourceNode, e.targetNode);
          d3.select(this).select('line')
            .attr('x1', pts.x1)
            .attr('y1', pts.y1)
            .attr('x2', pts.x2)
            .attr('y2', pts.y2);
        });
      }
    });
}

// ─── Replay Cinematic Animation Anytime ───────────────────────────
function replayCinematicGraph() {
  if (!graphState.nodes.length) return;
  renderGraph(true, false);
}

// ─── Connection Highlighting on Hover ─────────────────────────────
function highlightConnections(hoveredNode) {
  if (!nodeLayer || !linkLayer) return;
  const connectedIds = new Set([hoveredNode.id]);

  linkLayer.selectAll('.link-group').each(function(d) {
    const sId = d.sourceNode ? d.sourceNode.id : (d.source?.id || d.source);
    const tId = d.targetNode ? d.targetNode.id : (d.target?.id || d.target);
    if (sId === hoveredNode.id || tId === hoveredNode.id) {
      connectedIds.add(sId);
      connectedIds.add(tId);
      d3.select(this).select('line')
        .classed('highlighted', true)
        .classed('dimmed', false)
        .attr('marker-end', 'url(#arrow-active)');
    } else {
      d3.select(this).select('line')
        .classed('highlighted', false)
        .classed('dimmed', true);
    }
  });

  nodeLayer.selectAll('.node-group').each(function(d) {
    d3.select(this).classed('dimmed', !connectedIds.has(d.id));
  });
}

function unhighlightConnections() {
  if (!nodeLayer || !linkLayer) return;
  linkLayer.selectAll('.link-group line')
    .classed('highlighted', false)
    .classed('dimmed', false)
    .attr('marker-end', 'url(#arrow)');
  nodeLayer.selectAll('.node-group')
    .classed('dimmed', false);
  applyFilterVisibility();
}

// ─── Interactive Elastic Drag (Whole Graph Stretches & Plays!) ───
function dragStart(event, d) {
  d3.select(this).raise();
  if (!simulation) {
    const wrapper = document.getElementById('graph-canvas-wrapper');
    initInteractiveSimulation(
      graphState.nodes,
      currentResolvedEdges,
      wrapper?.clientWidth || 800,
      wrapper?.clientHeight || 600
    );
  }
  if (!event.active) simulation.alphaTarget(0.35).restart();
  d.fx = d.x;
  d.fy = d.y;
}

function dragging(event, d) {
  d.fx = event.x;
  d.fy = event.y;
}

function dragEnd(event, d) {
  if (simulation && !event.active) simulation.alphaTarget(0);
  d.fx = null;
  d.fy = null;
}

// ─── Zoom Reset (Auto-Fit) ────────────────────────────────────────
function resetZoom() {
  if (graphState.nodes.length) {
    fitGraphToViewport(graphState.nodes, 550);
  } else if (svgRoot) {
    svgRoot.transition().duration(550)
      .call(zoomBehavior.transform, d3.zoomIdentity);
  }
}

// ─── Filter & Search (Zero Movement!) ─────────────────────────────
function getVisibleNodes() {
  return graphState.nodes.filter(n => {
    const typeMatch = (activeFilter === 'all') || (n.type === activeFilter);
    const searchMatch = !searchQuery ||
      (n.label || '').toLowerCase().includes(searchQuery) ||
      (n.description || '').toLowerCase().includes(searchQuery);
    return typeMatch && searchMatch;
  });
}

function applyFilterVisibility() {
  if (!nodeLayer || !linkLayer) return;
  const visibleIds = new Set(getVisibleNodes().map(n => n.id));
  const isFiltering = activeFilter !== 'all' || !!searchQuery;

  nodeLayer.selectAll('.node-group').each(function(d) {
    const match = visibleIds.has(d.id);
    d3.select(this)
      .classed('filtered-out', isFiltering && !match);
  });

  linkLayer.selectAll('.link-group').each(function(e) {
    const match = visibleIds.has(e.sourceNode.id) && visibleIds.has(e.targetNode.id);
    d3.select(this).select('line')
      .classed('filtered-out', isFiltering && !match);
  });
}

function filterByType(type, btn) {
  activeFilter = type;
  document.querySelectorAll('.filter-pill').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  applyFilterVisibility();
}

function filterNodes(query) {
  searchQuery = query.toLowerCase().trim();
  applyFilterVisibility();
}

// ─── Add Nodes Incrementally (Existing Stay Locked, New Draw In!) ─
function addNodesToGraph(newNodes, newEdges) {
  const existingIds = new Set(graphState.nodes.map(n => n.id));
  const trulyNew = (newNodes || []).filter(n => !existingIds.has(n.id));
  graphState.nodes = [...graphState.nodes, ...trulyNew];

  const edgeKey = e => `${e.source}|${e.target}|${e.relation}`;
  const existingEdgeKeys = new Set(graphState.edges.map(edgeKey));
  const newUniqueEdges = (newEdges || []).filter(e => !existingEdgeKeys.has(edgeKey(e)));
  graphState.edges = [...graphState.edges, ...newUniqueEdges];

  const wrapper = document.getElementById('graph-canvas-wrapper');
  const W = wrapper.clientWidth || 800;
  const H = wrapper.clientHeight || 600;

  // Solve positions for ONLY the newly added nodes while keeping existing nodes locked
  computeStaticLayout(graphState.nodes, graphState.edges, W, H, true);
  fitGraphToViewport(graphState.nodes, 500);

  const nodeMap = new Map(graphState.nodes.map(n => [n.id, n]));
  const runId = animationRunId;

  // Draw new circles one by one
  trulyNew.forEach((d, idx) => {
    scheduleCinematic(() => {
      const g = createNodeElement(d, true);
      animateCircleDraw(g, d);
    }, idx * 200, runId);
  });

  // Shoot new lines one by one
  const edgeStart = trulyNew.length * 200 + 300;
  const resolvedNew = [];
  newUniqueEdges.forEach(e => {
    const src = nodeMap.get(e.source);
    const tgt = nodeMap.get(e.target);
    if (src && tgt && src.id !== tgt.id) {
      const obj = {
        source: e.source,
        target: e.target,
        sourceNode: src,
        targetNode: tgt,
        relation: e.relation || '',
        strength: e.strength || 0.75,
        description: e.description || ''
      };
      currentResolvedEdges.push(obj);
      resolvedNew.push(obj);
    }
  });

  resolvedNew.forEach((edgeObj, idx) => {
    scheduleCinematic(() => {
      createAndAnimateEdge(edgeObj, true);
    }, edgeStart + idx * 120, runId);
  });

  scheduleCinematic(() => {
    initInteractiveSimulation(graphState.nodes, currentResolvedEdges, W, H);
  }, edgeStart + resolvedNew.length * 120 + 400, runId);

  updateStats();
}

// ─── Update node properties ───────────────────────────────────────
function mergeNodeUpdates(mergedNodes) {
  (mergedNodes || []).forEach(m => {
    const existing = graphState.nodes.find(n => n.id === m.existing_id);
    if (existing && m.updates) {
      Object.assign(existing, m.updates);
    }
  });
}

// ─── Stats update ─────────────────────────────────────────────────
function updateStats() {
  document.getElementById('stat-nodes').textContent = `${graphState.nodes.length} nodes`;
  document.getElementById('stat-edges').textContent = `${graphState.edges.length} edges`;
  document.getElementById('stat-issues').textContent = `${graphState.issues.length} issues`;
}

// ─── Tooltip ──────────────────────────────────────────────────────
function showTooltip(event, d) {
  if (!tooltipEl) return;
  tooltipEl.innerHTML = `<strong>${d.label || d.id}</strong><br/><span style="color:#8A94A8;font-size:11px;text-transform:uppercase;letter-spacing:0.06em">${d.type || ''}</span>`;
  tooltipEl.classList.add('visible');
  moveTooltip(event);
}

function moveTooltip(event) {
  if (!tooltipEl) return;
  tooltipEl.style.left = (event.clientX + 14) + 'px';
  tooltipEl.style.top  = (event.clientY - 10) + 'px';
}

function hideTooltip() {
  if (tooltipEl) tooltipEl.classList.remove('visible');
}

// ─── Select node ──────────────────────────────────────────────────
function selectNode(d) {
  selectedNodeId = d.id;
  if (nodeLayer) {
    nodeLayer.selectAll('.node-group')
      .classed('selected', n => n.id === d.id);
  }
  openInspector(d);
}

// ─── Toggle issues panel ──────────────────────────────────────────
function toggleIssues() {
  const panel = document.getElementById('issues-panel');
  if (panel.classList.contains('open')) {
    closeIssuesPanel();
  } else {
    closeQAPanel();
    closeInspector();
    renderIssuesPanel();
    panel.classList.remove('hidden');
    requestAnimationFrame(() => panel.classList.add('open'));
    document.getElementById('panel-backdrop').classList.remove('hidden');
  }
}

function closeIssuesPanel() {
  const panel = document.getElementById('issues-panel');
  if (panel) panel.classList.remove('open');
  document.getElementById('panel-backdrop').classList.add('hidden');
}

function renderIssuesPanel() {
  const container = document.getElementById('issues-list-container');
  container.innerHTML = '';

  if (!graphState.issues.length) {
    container.innerHTML = '<p style="color:var(--text-muted);font-size:13px;padding:16px">No issues found.</p>';
    return;
  }

  graphState.issues.forEach(issue => {
    const card = document.createElement('div');
    card.className = `issue-card ${issue.type}`;

    const header = document.createElement('div');
    header.className = 'issue-card-header';
    header.innerHTML = `
      <span class="issue-icon">${ISSUE_ICONS[issue.type] || '⚠'}</span>
      <span class="issue-title">${issue.title || issue.type}</span>
      <span class="issue-severity ${issue.severity || 'medium'}">${issue.severity || 'medium'}</span>
    `;

    const desc = document.createElement('p');
    desc.className = 'issue-description';
    desc.textContent = issue.description || '';

    const suggestion = document.createElement('p');
    suggestion.className = 'issue-suggestion';
    suggestion.textContent = issue.suggestion ? `💡 ${issue.suggestion}` : '';

    card.appendChild(header);
    card.appendChild(desc);
    if (issue.suggestion) card.appendChild(suggestion);
    container.appendChild(card);
  });
}

// ─── Close all panels ─────────────────────────────────────────────
function closeAllPanels() {
  closeIssuesPanel();
  closeQAPanel();
  closeInspector();
}

// ─── Show toast ───────────────────────────────────────────────────
function showToast(msg) {
  let toast = document.querySelector('.toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.className = 'toast';
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 3000);
}
