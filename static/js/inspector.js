/**
 * PLANWEAVE — Node Inspector Module
 * Handles the slide-in inspector panel on node click.
 */

// ─── Open inspector for a node ────────────────────────────────────
function openInspector(node) {
  const panel = document.getElementById('inspector-panel');

  // Type badge
  const badge = document.getElementById('inspector-type-badge');
  badge.textContent = node.type || 'concept';
  badge.setAttribute('data-type', node.type || 'concept');

  // Label
  document.getElementById('inspector-label').textContent = node.label || node.id;

  // Description
  document.getElementById('inspector-description').textContent =
    node.description || 'No description available.';

  // Source sentence
  document.getElementById('inspector-source').textContent =
    node.source_sentence || '—';

  // Importance bar
  const imp = parseFloat(node.importance) || 0.5;
  document.getElementById('inspector-importance-bar').style.width = (imp * 100) + '%';
  document.getElementById('inspector-importance-val').textContent =
    Math.round(imp * 100) + '% importance';

  // Connected nodes
  renderConnections(node);

  // Issues
  renderNodeIssues(node);

  // Show panel
  panel.classList.remove('hidden');
  // Animate in
  requestAnimationFrame(() => panel.classList.add('open'));
}

// ─── Close inspector ──────────────────────────────────────────────
function closeInspector() {
  const panel = document.getElementById('inspector-panel');
  panel.classList.remove('open');
  selectedNodeId = null;
  // Deselect in graph
  if (nodeLayer) {
    nodeLayer.selectAll('.node-group').classed('selected', false);
  }
}

// ─── Render connected nodes ───────────────────────────────────────
function renderConnections(node) {
  const container = document.getElementById('inspector-connections');
  container.innerHTML = '';

  const nodeId = node.id;
  const connected = [];

  graphState.edges.forEach(edge => {
    const srcId = edge.source?.id || edge.source;
    const tgtId = edge.target?.id || edge.target;

    if (srcId === nodeId) {
      const targetNode = graphState.nodes.find(n => n.id === tgtId);
      if (targetNode) {
        connected.push({ node: targetNode, relation: edge.relation, direction: '→' });
      }
    } else if (tgtId === nodeId) {
      const sourceNode = graphState.nodes.find(n => n.id === srcId);
      if (sourceNode) {
        connected.push({ node: sourceNode, relation: edge.relation, direction: '←' });
      }
    }
  });

  if (connected.length === 0) {
    container.innerHTML = '<span style="color:var(--text-muted);font-size:12px">No connections found.</span>';
    return;
  }

  // Sort by importance
  connected.sort((a, b) => (b.node.importance || 0) - (a.node.importance || 0));
  connected.slice(0, 10).forEach(({ node: connNode, relation, direction }) => {
    const item = document.createElement('div');
    item.className = 'connection-item';
    item.onclick = () => {
      const d = graphState.nodes.find(n => n.id === connNode.id);
      if (d) {
        // Pan graph to node
        focusNode(d);
        selectNode(d);
      }
    };

    const dot = document.createElement('span');
    dot.className = 'connection-dot';
    dot.style.background = NODE_COLORS[connNode.type] || '#888';

    const label = document.createElement('span');
    label.className = 'connection-label';
    label.textContent = `${direction} ${connNode.label || connNode.id}`;

    const rel = document.createElement('span');
    rel.className = 'connection-relation';
    rel.textContent = relation || '';

    item.appendChild(dot);
    item.appendChild(label);
    item.appendChild(rel);
    container.appendChild(item);
  });
}

// ─── Render issues for node ───────────────────────────────────────
function renderNodeIssues(node) {
  const section = document.getElementById('inspector-issues-section');
  const container = document.getElementById('inspector-issues');
  container.innerHTML = '';

  const nodeIssues = graphState.issues.filter(issue =>
    (issue.affected_nodes || []).includes(node.id)
  );

  if (nodeIssues.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = '';

  nodeIssues.forEach(issue => {
    const item = document.createElement('div');
    item.className = 'issue-item-mini';
    item.style.borderLeftColor = ISSUE_COLORS[issue.type] || '#F0A500';
    item.style.background = hexToRgba(ISSUE_COLORS[issue.type] || '#F0A500', 0.06);
    item.innerHTML = `
      <strong style="font-size:12px;color:var(--text-primary)">
        ${ISSUE_ICONS[issue.type] || '⚠'} ${issue.title || issue.type}
      </strong>
      <p style="font-size:12px;color:var(--text-secondary);margin-top:4px;line-height:1.5">
        ${issue.description || ''}
      </p>
    `;
    container.appendChild(item);
  });
}

// ─── Pan graph to focus on a node ────────────────────────────────
function focusNode(d) {
  if (!svgRoot || !zoomBehavior) return;
  const wrapper = document.getElementById('graph-canvas-wrapper');
  const W = wrapper.clientWidth;
  const H = wrapper.clientHeight;

  const scale = 1.5;
  const tx = W / 2 - scale * (d.x || 0);
  const ty = H / 2 - scale * (d.y || 0);

  svgRoot.transition().duration(600)
    .call(
      zoomBehavior.transform,
      d3.zoomIdentity.translate(tx, ty).scale(scale)
    );
}

// ─── Utility: hex to rgba ─────────────────────────────────────────
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}
