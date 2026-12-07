/**
 * PLANWEAVE — Analyzer Module
 * Handles SSE streaming for analysis, update, and Q&A flows.
 * Also manages UI state transitions between input and graph views.
 */

// ─── App state ────────────────────────────────────────────────────
const APP = {
  sessionId: null,
  planText: '',
  isAnalyzing: false,
  hasGraph: false,
};

// ─── Initialize on load ───────────────────────────────────────────
window.addEventListener('DOMContentLoaded', () => {
  initGraph();

  // Auto-resize textarea
  const ta = document.getElementById('plan-input');
  ta.addEventListener('input', () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, window.innerHeight * 0.4) + 'px';
  });
});

// ─── Start analysis ───────────────────────────────────────────────
async function startAnalysis() {
  const planText = document.getElementById('plan-input').value.trim();
  if (!planText) {
    showToast('Please enter a plan first.');
    return;
  }

  if (APP.isAnalyzing) return;
  APP.isAnalyzing = true;
  APP.planText = planText;

  // Generate new session ID
  APP.sessionId = 'sess_' + Date.now().toString(36);

  // Reset graph state & panels so AI always thinks 100% freshly
  graphState.nodes = [];
  graphState.edges = [];
  graphState.issues = [];
  APP.renderedCinematic = false;
  hideFeasibilityCard();
  closeAllPanels();
  const qaBox = document.getElementById('qa-messages');
  if (qaBox) qaBox.innerHTML = '';

  // Switch immediately to hi-tech canvas & show holographic scanner
  switchToGraphMode();
  APP.hasGraph = true;
  showCinematicLoader();

  // UI: disable button while weaving
  const analyzeBtn = document.getElementById('analyze-btn');
  analyzeBtn.disabled = true;
  analyzeBtn.querySelector('.btn-label').textContent = 'Weaving…';

  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plan: planText,
        session_id: APP.sessionId
      })
    });

    if (!response.ok) {
      throw new Error(`Server error: ${response.status}`);
    }

    await consumeSSE(response, handleAnalysisEvent);

  } catch (err) {
    hideCinematicLoader();
    showToast(`Error: ${err.message}`);
    console.error(err);
    resetAnalyzeButton();
    APP.isAnalyzing = false;
  }
}

// ─── SSE consumer ─────────────────────────────────────────────────
async function consumeSSE(response, eventHandler) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // Process complete SSE lines
    const lines = buffer.split('\n');
    buffer = lines.pop(); // Keep incomplete line

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try {
          const event = JSON.parse(line.slice(6));
          await eventHandler(event);
        } catch (e) {
          console.warn('SSE parse error:', e, line);
        }
      }
    }
  }
}

// ─── Analysis event handler ───────────────────────────────────────
async function handleAnalysisEvent(event) {
  const { type, payload } = event;

  switch (type) {
    case 'stage':
      break;

    case 'language':
      const badge = document.getElementById('lang-badge');
      const badgeText = document.getElementById('lang-badge-text');
      badge.classList.remove('hidden');
      if (payload.translated) {
        badgeText.textContent = `Detected: ${payload.detected} → translated`;
      } else {
        badgeText.textContent = `Detected: ${payload.detected}`;
      }
      break;

    case 'blocked':
      hideCinematicLoader(true);
      clearAnimationTimers();
      graphState.nodes = [];
      graphState.edges = [];
      graphState.issues = [];
      if (svgRoot) {
        if (linkLayer) linkLayer.selectAll('*').remove();
        if (effectLayer) effectLayer.selectAll('*').remove();
        if (nodeLayer) nodeLayer.selectAll('*').remove();
      }
      renderBlockedCard(payload);
      setMobileView('plan');
      resetAnalyzeButton();
      APP.isAnalyzing = false;
      updateStats();
      showToast('Request blocked: illegal or unsafe plan');
      break;

    case 'feasibility':
      renderFeasibilityCard(payload);
      break;

    case 'nodes':
      // Buffer nodes while edges compute so static coordinates never jump/move
      graphState.nodes = payload.nodes || [];
      showCinematicLoader();
      updateStats();
      break;

    case 'edges':
      graphState.edges = payload.edges || [];
      APP.renderedCinematic = true;
      // Launch full hi-tech cinematic build: draw circles 1-by-1 → shoot lines 1-by-1
      renderGraph(true, true);
      break;

    case 'issues':
      graphState.issues = payload.issues || [];
      // Apply issue halos smoothly without disturbing or moving any node
      if (APP.renderedCinematic) {
        applyIssuesOverlay(true);
      }
      break;

    case 'complete':
      APP.sessionId = payload.session_id || APP.sessionId;
      if (!APP.renderedCinematic && graphState.nodes.length) {
        APP.renderedCinematic = true;
        renderGraph(true, true);
      } else {
        hideCinematicLoader();
      }
      resetAnalyzeButton();
      APP.isAnalyzing = false;
      updateStats();
      showToast(`Graph built: ${graphState.nodes.length} nodes · ${graphState.edges.length} edges`);
      break;
  }
}

// ─── UI: Switch to graph mode ─────────────────────────────────────
function switchToGraphMode() {
  const inputPanel = document.getElementById('input-panel');
  const graphPanel = document.getElementById('graph-panel');
  const mobileTabs = document.getElementById('mobile-tabs');

  inputPanel.classList.add('graph-mode');
  graphPanel.classList.remove('hidden');
  if (mobileTabs) mobileTabs.classList.remove('hidden');
  setMobileView('graph');

  // Re-init graph with new dimensions
  initGraph();
}

// ─── Mobile View Switcher (Plan & Budget <-> Full-Screen Graph) ───
function setMobileView(view) {
  const main = document.querySelector('.app-main');
  const tabPlan = document.getElementById('tab-plan');
  const tabGraph = document.getElementById('tab-graph');
  if (!main) return;

  if (view === 'plan') {
    main.classList.add('mobile-show-plan');
    main.classList.remove('mobile-show-graph');
    if (tabPlan) tabPlan.classList.add('active');
    if (tabGraph) tabGraph.classList.remove('active');
  } else {
    main.classList.add('mobile-show-graph');
    main.classList.remove('mobile-show-plan');
    if (tabGraph) tabGraph.classList.add('active');
    if (tabPlan) tabPlan.classList.remove('active');
    // Re-center graph neatly to phone viewport once visible
    requestAnimationFrame(() => {
      if (typeof fitGraphToViewport === 'function' && graphState.nodes.length) {
        fitGraphToViewport(graphState.nodes, 250);
      }
    });
  }
}

// ─── Reset to input-only view ─────────────────────────────────────
function clearAll() {
  if (APP.isAnalyzing) return;

  graphState.nodes = [];
  graphState.edges = [];
  graphState.issues = [];
  APP.sessionId = null;
  APP.hasGraph = false;
  APP.planText = '';

  document.getElementById('plan-input').value = '';
  document.getElementById('plan-input').style.height = 'auto';
  document.getElementById('lang-badge').classList.add('hidden');
  hideFeasibilityCard();

  const inputPanel = document.getElementById('input-panel');
  const graphPanel = document.getElementById('graph-panel');
  const mobileTabs = document.getElementById('mobile-tabs');
  const main = document.querySelector('.app-main');
  inputPanel.classList.remove('graph-mode');
  graphPanel.classList.add('hidden');
  if (mobileTabs) mobileTabs.classList.add('hidden');
  if (main) main.classList.remove('mobile-show-graph', 'mobile-show-plan');

  closeAllPanels();
  clearAnimationTimers();
  hideCinematicLoader();

  if (svgRoot) svgRoot.selectAll('*').remove();
  updateStats();
}

function resetAnalyzeButton() {
  const btn = document.getElementById('analyze-btn');
  btn.disabled = false;
  btn.querySelector('.btn-label').textContent = 'Weave Plan';
}

// ─── Reality Check / Feasibility Card ─────────────────────────────
function hideFeasibilityCard() {
  const card = document.getElementById('feasibility-card');
  if (card) {
    card.classList.add('hidden');
    card.classList.remove('verdict-unrealistic', 'verdict-challenging', 'verdict-feasible', 'verdict-blocked');
  }
}

function renderBlockedCard(data) {
  const card = document.getElementById('feasibility-card');
  if (!card) return;
  card.classList.remove('hidden', 'verdict-unrealistic', 'verdict-challenging', 'verdict-feasible');
  card.classList.add('verdict-blocked', 'verdict-unrealistic');

  document.getElementById('feas-badge').textContent = '🚫 BLOCKED';
  document.getElementById('feas-score').textContent = 'NOT ALLOWED';
  document.getElementById('feas-headline').textContent = (data && data.title) || 'Plan Blocked — Illegal or Unsafe Activity';
  document.getElementById('feas-reason').textContent = (data && data.reason) || 'PLANWEAVE cannot generate plans, graphs, or budgets for illegal or harmful activities.';

  ['feas-overbudget', 'feas-requirement', 'feas-budget-wrap', 'feas-loans-wrap', 'feas-alts-wrap'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
}

function renderFeasibilityCard(data) {
  const card = document.getElementById('feasibility-card');
  if (!card || !data) return;

  const verdict = String(data.verdict || 'challenging').toLowerCase();
  const score = Number.isFinite(Number(data.score)) ? Math.max(0, Math.min(100, Math.round(Number(data.score)))) : 50;

  card.classList.remove('hidden', 'verdict-unrealistic', 'verdict-challenging', 'verdict-feasible');

  const badge = document.getElementById('feas-badge');
  if (verdict === 'unrealistic') {
    card.classList.add('verdict-unrealistic');
    badge.textContent = '✗ UNREALISTIC';
  } else if (verdict === 'feasible') {
    card.classList.add('verdict-feasible');
    badge.textContent = '✓ REALISTIC';
  } else {
    card.classList.add('verdict-challenging');
    badge.textContent = '⚠ CHALLENGING';
  }

  document.getElementById('feas-score').textContent = `${score} / 100`;
  document.getElementById('feas-headline').textContent = data.headline || '';
  document.getElementById('feas-reason').textContent = data.reason || '';

  const overEl = document.getElementById('feas-overbudget');
  if (overEl) {
    if (data.overbudget_notice) {
      overEl.textContent = `💰 ${data.overbudget_notice}`;
      overEl.classList.remove('hidden');
    } else {
      overEl.classList.add('hidden');
    }
  }

  const reqEl = document.getElementById('feas-requirement');
  if (data.estimated_requirement) {
    reqEl.textContent = data.estimated_requirement;
    reqEl.classList.remove('hidden');
  } else {
    reqEl.classList.add('hidden');
  }

  const budgetWrap = document.getElementById('feas-budget-wrap');
  const budgetList = document.getElementById('feas-budget-list');
  if (budgetWrap && budgetList) {
    budgetList.innerHTML = '';
    const items = Array.isArray(data.budget_breakdown) ? data.budget_breakdown.filter(b => b && b.category) : [];
    if (items.length) {
      items.forEach(item => {
        const pct = Math.max(0, Math.min(100, Math.round(Number(item.percent) || 0)));
        const isSurplus = /surplus|saving|unspent|excess|reserve/i.test(item.category);
        const row = document.createElement('div');
        row.className = isSurplus ? 'feas-budget-row surplus' : 'feas-budget-row';
        row.innerHTML = `
          <div class="feas-budget-top">
            <span class="feas-budget-cat"></span>
            <span class="feas-budget-amt"></span>
          </div>
          <div class="feas-budget-bar-track">
            <div class="feas-budget-bar-fill" style="width:${pct}%"></div>
          </div>
        `;
        row.querySelector('.feas-budget-cat').textContent = item.category;
        row.querySelector('.feas-budget-amt').textContent = `${item.amount || ''}${pct ? ` (${pct}%)` : ''}`;
        budgetList.appendChild(row);
      });
      budgetWrap.classList.remove('hidden');
    } else {
      budgetWrap.classList.add('hidden');
    }
  }

  const loansWrap = document.getElementById('feas-loans-wrap');
  const loansList = document.getElementById('feas-loans');
  if (loansWrap && loansList) {
    loansList.innerHTML = '';
    const loans = Array.isArray(data.funding_options) ? data.funding_options.filter(Boolean) : [];
    if (loans.length) {
      loans.forEach(item => {
        const li = document.createElement('li');
        li.textContent = item;
        loansList.appendChild(li);
      });
      loansWrap.classList.remove('hidden');
    } else {
      loansWrap.classList.add('hidden');
    }
  }

  const altsWrap = document.getElementById('feas-alts-wrap');
  const altsList = document.getElementById('feas-alts');
  altsList.innerHTML = '';
  const alts = Array.isArray(data.alternatives) ? data.alternatives.filter(Boolean) : [];
  if (alts.length) {
    alts.slice(0, 3).forEach(item => {
      const li = document.createElement('li');
      li.textContent = item;
      altsList.appendChild(li);
    });
    altsWrap.classList.remove('hidden');
  } else {
    altsWrap.classList.add('hidden');
  }
}

// ─── Q&A ──────────────────────────────────────────────────────────
let qaStreamingBubble = null;

async function submitQuestion() {
  const input = document.getElementById('qa-input');
  const question = input.value.trim();
  if (!question) return;
  input.value = '';
  await askQuestion(question);
}

async function askQuestion(question) {
  if (!APP.sessionId) {
    showToast('Analyze a plan first.');
    return;
  }

  showQAPanel(true);

  const messages = document.getElementById('qa-messages');

  // User bubble
  const userBubble = document.createElement('div');
  userBubble.className = 'qa-bubble user';
  userBubble.textContent = question;
  messages.appendChild(userBubble);

  // AI streaming bubble
  const aiBubble = document.createElement('div');
  aiBubble.className = 'qa-bubble assistant streaming';
  aiBubble.innerHTML = '<span class="spinner"></span>';
  messages.appendChild(aiBubble);
  messages.scrollTop = messages.scrollHeight;

  qaStreamingBubble = aiBubble;
  let fullAnswer = '';
  let started = false;

  try {
    const res = await fetch('/api/question', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        question,
        session_id: APP.sessionId
      })
    });

    await consumeSSE(res, async (event) => {
      if (event.type === 'qa_token') {
        if (!started) {
          aiBubble.innerHTML = '';
          started = true;
        }
        fullAnswer += event.payload.token;
        aiBubble.innerHTML = formatQAMarkdown(fullAnswer);
        messages.scrollTop = messages.scrollHeight;
      } else if (event.type === 'qa_done') {
        aiBubble.innerHTML = formatQAMarkdown(fullAnswer);
        aiBubble.classList.remove('streaming');
      }
    });
  } catch (err) {
    aiBubble.textContent = `Error: ${err.message}`;
    aiBubble.classList.remove('streaming');
  }
}

// ─── Safe clean Markdown renderer for Q&A bubbles ─────────────────
function formatQAMarkdown(raw) {
  if (!raw) return '';
  // Strip any stray web citation brackets like 【1†L10-L20】 and escape HTML
  const cleaned = raw.replace(/【[^】]*】/g, '');
  const escaped = cleaned
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const inline = (str) => str
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.+?)\*/g, '<em>$1</em>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');

  const lines = escaped.split(/\r?\n/);
  let html = '';
  let inList = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (inList) { html += '</ul>'; inList = false; }
      continue;
    }

    const bulletMatch = trimmed.match(/^[-*•]\s+(.*)$/) || trimmed.match(/^\d+\.\s+(.*)$/);
    if (bulletMatch) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += `<li>${inline(bulletMatch[1])}</li>`;
    } else {
      if (inList) { html += '</ul>'; inList = false; }
      const headingMatch = trimmed.match(/^#{1,3}\s+(.*)$/);
      if (headingMatch) {
        html += `<p class="qa-heading"><strong>${inline(headingMatch[1])}</strong></p>`;
      } else {
        html += `<p>${inline(trimmed)}</p>`;
      }
    }
  }
  if (inList) html += '</ul>';
  return html;
}

// ─── Panel visibility ─────────────────────────────────────────────
function showQAPanel(forceOpen = false) {
  const panel = document.getElementById('qa-panel');
  if (panel.classList.contains('open')) {
    if (!forceOpen) closeQAPanel();
    return;
  }
  closeIssuesPanel();
  closeInspector();
  panel.classList.remove('hidden');
  requestAnimationFrame(() => panel.classList.add('open'));
  document.getElementById('panel-backdrop').classList.remove('hidden');
}

function closeQAPanel() {
  const panel = document.getElementById('qa-panel');
  if (panel) panel.classList.remove('open');
  document.getElementById('panel-backdrop').classList.add('hidden');
}

// ─── Utility ──────────────────────────────────────────────────────
function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}
