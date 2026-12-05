# PLANWEAVE — Living Semantic Plan Analyzer

> Transform any plan into an interactive, evolving knowledge graph powered by Groq Cloud AI.

---

## What it does

You type any plan (business idea, research plan, travel plan, study plan...) in **any language**. PLANWEAVE uses the Groq Cloud LLM API to:

1. **Detect & translate** the language automatically
2. **Extract concepts** → goals, actions, constraints, assumptions, resources, stakeholders, risks, dependencies
3. **Discover relationships** between all extracted concepts
4. **Analyze issues** → contradictions, missing components, hidden dependencies, risks
5. **Render an Obsidian-style graph** with interactive zoom, pan, filter, and search
6. **Click any node** to see its meaning, source sentence, connections, and related issues
7. **Ask questions** → "What is missing?", "Find contradictions", "What depends on this?"
8. **Add more information** → graph updates incrementally without starting over

---

## Quick Start

### Prerequisites
- Python 3.9+
- A [Groq API key](https://console.groq.com/) saved in `.env` (`GROQ_API_KEY=...`)

### Run (Windows)
```
Double-click start.bat
```

Or manually:
```bash
pip install -r requirements.txt
python app.py
# Then open http://localhost:5000
```

---

## Configuration (`.env`)

Configure your Groq API key and model in `.env`:
```env
GROQ_API_KEY=your_groq_api_key_here
GROQ_MODEL=openai/gpt-oss-120b
```

---

## Architecture

```
Browser (D3.js + Vanilla JS)
    ↕ SSE streaming + REST
Flask app (app.py)
    ↕ HTTPS (OpenAI-compatible)
Groq Cloud API → openai/gpt-oss-120b (configurable via GROQ_MODEL)
```

### Analysis Pipeline (3 stages)
1. **Concept Extraction** → Structured JSON of all nodes
2. **Relationship Discovery** → All edges between nodes  
3. **Issue Analysis** → Contradictions, gaps, risks

Each stage streams results back in real-time via Server-Sent Events (SSE).

---

## File Structure

```
NLP_PROJECT_CORTEX/
├── app.py                  # Flask backend (main logic)
├── requirements.txt        # Python dependencies
├── start.bat               # One-click Windows launcher
├── static/
│   ├── css/style.css       # Full design system (dark theme)
│   └── js/
│       ├── graph.js        # D3.js force-directed graph engine
│       ├── analyzer.js     # SSE client + UI state machine
│       └── inspector.js    # Node inspector panel + Q&A
└── templates/
    └── index.html          # Main SPA
```

---

## Node Types

| Type | Color | Meaning |
|------|-------|---------|
| 🔵 Goal | Blue | Desired outcomes |
| 🟢 Action | Green | Steps to be taken |
| 🟠 Constraint | Orange | Limitations, rules |
| 🔴 Risk | Red | Things that could go wrong |
| 🟣 Stakeholder | Purple | People / organizations involved |
| 🩵 Dependency | Teal | Prerequisites, dependencies |
| 🟡 Assumption | Yellow | Assumed truths |
| 🟤 Resource | Brown | Required resources |
| ⚫ Concept | Gray | General ideas |

## Issue Types

| Icon | Type | Meaning |
|------|------|---------|
| 🔴 | Contradiction | Two conflicting elements |
| 🟠 | Missing Component | Required but absent elements |
| 🟡 | Hidden Dependency | Implicit prerequisites |
| 🔵 | Assumption | Unvalidated assumptions |
| ⚠️ | Risk | Potential failure points |
| 🔗 | Important Connection | Critical but non-obvious links |
