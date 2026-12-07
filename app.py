"""
PLANWEAVE — Backend Server
Flask app that connects to Groq Cloud LLM and provides
SSE-streaming endpoints for semantic plan analysis.
"""

import json
import time
import uuid
import threading
import os
import re as _re
from datetime import datetime
from flask import Flask, request, jsonify, Response, render_template, stream_with_context
from flask_cors import CORS
import requests
from langdetect import detect, LangDetectException
from deep_translator import GoogleTranslator
from dotenv import load_dotenv

# ─────────────────────────────────────────────
# Load Environment & Configuration (Multi-Key Failover)
# ─────────────────────────────────────────────
if os.path.exists(".env"):
    load_dotenv(override=True)

GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions"
GROQ_MODEL = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b").strip()

_PLACEHOLDER_PREFIXES = ("your_", "paste_", "replace_", "example_")
_key_cooldowns = {}
_key_lock = threading.Lock()


def _is_valid_key(val: str) -> bool:
    if not val:
        return False
    low = val.strip().lower()
    if not low or any(low.startswith(p) for p in _PLACEHOLDER_PREFIXES):
        return False
    return True


def get_groq_keys() -> list[str]:
    """
    Dynamically collect all configured Groq API keys in priority order:
    GROQ_API_KEY (supports single or comma-separated), GROQ_API_KEY_2 .. GROQ_API_KEY_10.
    Reloads .env if present locally so newly pasted keys work immediately.
    """
    if os.path.exists(".env"):
        load_dotenv(override=True)

    raw_values = [os.getenv("GROQ_API_KEY", "")]
    for idx in range(2, 11):
        raw_values.append(os.getenv(f"GROQ_API_KEY_{idx}", ""))

    keys = []
    seen = set()
    for raw in raw_values:
        for part in (raw or "").split(","):
            k = part.strip()
            if _is_valid_key(k) and k not in seen:
                seen.add(k)
                keys.append(k)
    return keys


def get_groq_models() -> list[str]:
    """
    Return ordered list of Groq models for automatic capacity failover:
    Primary model (GROQ_MODEL, default openai/gpt-oss-120b) followed by
    fallback model (GROQ_FALLBACK_MODEL, default openai/gpt-oss-20b),
    which has its own independent 8,000 TPM + 1,000 req/day bucket per key.
    """
    primary = os.getenv("GROQ_MODEL", "openai/gpt-oss-120b").strip() or "openai/gpt-oss-120b"
    fallback = os.getenv("GROQ_FALLBACK_MODEL", "openai/gpt-oss-20b").strip()
    models = [primary]
    if fallback and fallback != primary:
        models.append(fallback)
    return models


def get_groq_config():
    """Dynamically get latest API keys list and primary model."""
    keys = get_groq_keys()
    models = get_groq_models()
    return keys, models[0]


def _ordered_key_model_pairs(keys: list[str], models: list[str]) -> list[tuple[int, str, str]]:
    """
    Build priority-ordered (key_num, api_key, model) pairs:
    Tries all ready keys on the primary model first, then all ready keys on
    the fallback model, and finally cooling-down pairs sorted by soonest recovery.
    """
    now = time.time()
    ready = []
    cooling = []
    with _key_lock:
        for model in models:
            for idx, k in enumerate(keys, start=1):
                until = _key_cooldowns.get((k, model), 0.0)
                if until <= now:
                    ready.append((idx, k, model))
                else:
                    cooling.append((until, idx, k, model))
    cooling.sort(key=lambda item: item[0])
    return ready + [(idx, k, model) for _, idx, k, model in cooling]


def _mark_pair_cooldown(api_key: str, model: str, seconds: float):
    with _key_lock:
        _key_cooldowns[(api_key, model)] = time.time() + max(1.0, seconds)


def _mark_key_all_models_cooldown(api_key: str, models: list[str], seconds: float):
    until = time.time() + max(1.0, seconds)
    with _key_lock:
        for m in models:
            _key_cooldowns[(api_key, m)] = until


# ─────────────────────────────────────────────
# Flask App
# ─────────────────────────────────────────────
app = Flask(__name__)
app.config["TEMPLATES_AUTO_RELOAD"] = True
app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 0
CORS(app)

# In-memory graph store per session
graph_sessions = {}
sessions_lock = threading.Lock()


# ─────────────────────────────────────────────
# Helper: Talk to Groq (streaming, multi-key failover)
# ─────────────────────────────────────────────
def _parse_retry_after(resp, default_wait: float = 4.0) -> float:
    """Extract wait duration in seconds from Groq 429 headers/body."""
    retry_after = resp.headers.get("retry-after")
    if retry_after:
        try:
            return min(max(float(retry_after), 1.0), 60.0)
        except ValueError:
            pass
    return default_wait


_LIVE_SEARCH_RE = _re.compile(
    r"\b(land|acre|acres|sq\s*ft|sq\s*yd|yard|plot|real\s*estate|property|rent|lease|"
    r"price|prices|rate|rates|cost|costs|worth|valuation|appreciation|flip|resell|"
    r"location|locations|area|corridor|hyderabad|bangalore|bengaluru|mumbai|delhi|chennai|pune|kolkata|noida|gurgaon|"
    r"gold|silver|stock|stocks|nifty|crypto|bitcoin|salary|salaries|loan|mudra|svanidhi|subsidy|tax|stamp\s*duty|gst|current|today|latest)\b",
    _re.IGNORECASE,
)


def needs_live_web_search(text: str) -> bool:
    """Return True if the plan/question involves live market/location/property prices."""
    return bool(text and _LIVE_SEARCH_RE.search(text))


def strip_web_citations(text: str) -> str:
    """Remove raw browser_search inline citation brackets like 【1†L85-L90】."""
    if not text:
        return ""
    return _re.sub(r"【[^】]*】", "", text)


def _current_month_year() -> str:
    return datetime.now().strftime("%B %Y")


def fetch_live_market_facts(plan_text: str) -> str:
    """
    Use Groq's built-in live browser_search tool to fetch current real-world
    prices/rates before building the Feasibility & Budget Split for plans
    involving real estate, land, rents, or location-specific costs.
    """
    today = _current_month_year()
    msgs = [
        {
            "role": "system",
            "content": (
                f"Today is {today}. You are a strict, factual market-research assistant. "
                f"Run 1 focused web search for CURRENT {today} real-world prices, land/rent rates, taxes, or costs relevant to the plan. "
                "CRITICAL UNIT CHECK: Never confuse per-plot or per-sq-yard prices with per-acre prices (1 acre = 4,840 sq yards). "
                "For Indian real estate, distinguish prime urban HMDA land (often ₹20–120+ crore/acre) from far-outskirts agricultural land. "
                "Return ONLY 4-5 concise bullet points in Indian ₹ lakhs/crores (if Indian context) with verified figures. Never invent stats or future dates in the past."
            ),
        },
        {
            "role": "user",
            "content": f"Search current {today} real-world market prices/costs/rates relevant to this plan:\n{plan_text}",
        },
    ]
    raw = groq_complete(msgs, as_json=False, use_web_search=True, max_tokens=360)
    if not raw or raw.startswith("[ERROR]"):
        return ""
    return strip_web_citations(raw).strip()


def groq_stream(messages: list, session_id: str = None, use_web_search: bool = False):
    """
    Stream tokens from Groq API with automatic multi-key + multi-model failover.
    Supports Groq's built-in live browser_search tool for real-time prices/data.
    """
    keys = get_groq_keys()
    models = get_groq_models()
    if not keys:
        yield "[ERROR] GROQ_API_KEY is not configured. Please paste your key in the .env file."
        return

    last_error = "Groq request failed."
    for round_idx in range(2):
        shortest_wait = None
        for key_num, api_key, model in _ordered_key_model_pairs(keys, models):
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json"
            }
            payload = {
                "model": model,
                "messages": messages,
                "stream": True,
                "temperature": 0.2,
                "max_tokens": 1024,
            }
            if "gpt-oss" in model:
                payload["reasoning_effort"] = "low"
                if use_web_search:
                    payload["tools"] = [{"type": "browser_search"}]
            try:
                with requests.post(
                    GROQ_API_URL,
                    headers=headers,
                    json=payload,
                    stream=True,
                    timeout=120
                ) as resp:
                    if resp.status_code == 429:
                        wait_sec = _parse_retry_after(resp, default_wait=15.0)
                        _mark_pair_cooldown(api_key, model, max(wait_sec, 30.0))
                        shortest_wait = wait_sec if shortest_wait is None else min(shortest_wait, wait_sec)
                        err_text = resp.text
                        try:
                            err_text = resp.json().get("error", {}).get("message", err_text)
                        except Exception:
                            pass
                        last_error = f"Groq API returned 429: {err_text}"
                        print(f"[GROQ] Key #{key_num} ({model}) hit 429 — failing over...")
                        continue

                    if resp.status_code in (401, 402, 403):
                        _mark_key_all_models_cooldown(api_key, models, 300.0)
                        last_error = f"Groq API Key #{key_num} rejected (HTTP {resp.status_code})"
                        print(f"[GROQ] Key #{key_num} auth/quota error ({resp.status_code}) — trying next key...")
                        continue

                    if resp.status_code == 404:
                        _mark_pair_cooldown(api_key, model, 600.0)
                        last_error = f"Model {model} unavailable on Key #{key_num}"
                        continue

                    if resp.status_code != 200:
                        err_text = resp.text
                        try:
                            err_text = resp.json().get("error", {}).get("message", err_text)
                        except Exception:
                            pass
                        yield f"[ERROR] Groq API returned {resp.status_code}: {err_text}"
                        return

                    in_think = False
                    in_cite = False
                    for line in resp.iter_lines():
                        if line:
                            decoded = line.decode("utf-8") if isinstance(line, bytes) else line
                            if decoded.startswith("data: "):
                                data_str = decoded[6:].strip()
                                if data_str == "[DONE]":
                                    break
                                try:
                                    chunk = json.loads(data_str)
                                    delta = chunk.get("choices", [{}])[0].get("delta", {})
                                    token = delta.get("content", "")
                                    if not token:
                                        continue

                                    if "<think>" in token:
                                        in_think = True
                                        parts = token.split("<think>", 1)
                                        if parts[0]:
                                            yield parts[0]
                                        token = parts[1]

                                    if in_think:
                                        if "</think>" in token:
                                            in_think = False
                                            token = token.split("</think>", 1)[1]
                                        else:
                                            continue

                                    # Filter out raw browser_search 【...】 citation tags cleanly
                                    cleaned = ""
                                    for ch in token:
                                        if ch == "【":
                                            in_cite = True
                                        elif ch == "】":
                                            in_cite = False
                                        elif not in_cite:
                                            cleaned += ch

                                    if cleaned:
                                        yield cleaned
                                except json.JSONDecodeError:
                                    continue
                    return
            except requests.exceptions.RequestException as e:
                last_error = f"Groq unreachable: {str(e)}"
                continue

        # All (key, model) buckets were rate-limited — wait briefly before 1 retry round
        if round_idx == 0 and shortest_wait is not None:
            time.sleep(min(shortest_wait, 15.0))
        else:
            break

    yield f"[ERROR] {last_error}"


# ─────────────────────────────────────────────
# Helper: Talk to Groq (complete, multi-key + multi-model failover)
# ─────────────────────────────────────────────
def groq_complete(messages: list, as_json: bool = True, use_web_search: bool = False, max_tokens: int = 2600) -> str:
    """
    Non-streaming call to Groq with automatic multi-key + multi-model failover.
    Supports optional live browser_search when as_json=False.
    """
    keys = get_groq_keys()
    models = get_groq_models()
    if not keys:
        return "[ERROR] GROQ_API_KEY is not configured. Please paste your key in the .env file."

    last_error = "Groq rate limit exceeded across all configured keys and models."
    for round_idx in range(2):
        shortest_wait = None
        for key_num, api_key, model in _ordered_key_model_pairs(keys, models):
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json"
            }
            payload = {
                "model": model,
                "messages": messages,
                "stream": False,
                "temperature": 0.2,
                "max_tokens": max_tokens,
            }
            if "gpt-oss" in model:
                payload["reasoning_effort"] = "low"
                if use_web_search and not as_json:
                    payload["tools"] = [{"type": "browser_search"}]
            if as_json:
                payload["response_format"] = {"type": "json_object"}

            try:
                resp = requests.post(
                    GROQ_API_URL,
                    headers=headers,
                    json=payload,
                    timeout=120
                )
                if resp.status_code == 429:
                    wait_sec = _parse_retry_after(resp, default_wait=15.0)
                    _mark_pair_cooldown(api_key, model, max(wait_sec, 30.0))
                    shortest_wait = wait_sec if shortest_wait is None else min(shortest_wait, wait_sec)
                    err_text = resp.text
                    try:
                        err_text = resp.json().get("error", {}).get("message", err_text)
                    except Exception:
                        pass
                    last_error = f"Groq API returned 429: {err_text}"
                    print(f"[GROQ] Key #{key_num} ({model}) hit 429 — failing over...")
                    continue

                if resp.status_code in (401, 402, 403):
                    _mark_key_all_models_cooldown(api_key, models, 300.0)
                    last_error = f"Groq API Key #{key_num} rejected (HTTP {resp.status_code})"
                    print(f"[GROQ] Key #{key_num} auth/quota error ({resp.status_code}) — trying next key...")
                    continue

                if resp.status_code == 404:
                    _mark_pair_cooldown(api_key, model, 600.0)
                    last_error = f"Model {model} unavailable on Key #{key_num}"
                    continue

                if resp.status_code != 200:
                    err_text = resp.text
                    try:
                        err_text = resp.json().get("error", {}).get("message", err_text)
                    except Exception:
                        pass
                    return f"[ERROR] Groq API returned {resp.status_code}: {err_text}"

                data = resp.json()
                return data.get("choices", [{}])[0].get("message", {}).get("content", "")
            except Exception as e:
                last_error = str(e)
                continue

        if round_idx == 0 and shortest_wait is not None:
            time.sleep(min(shortest_wait, 15.0))
        else:
            break

    return f"[ERROR] {last_error}"


def extract_json_from_text(text: str):
    """
    Robustly extract the first JSON object or array from LLM output.
    Handles markdown code fences, think tags, and repairs truncated JSON arrays.
    """
    import re
    if not text:
        return {}

    # Strip markdown fences
    clean = re.sub(r"```(?:json)?", "", text).strip()
    clean = re.sub(r"```", "", clean).strip()

    # Remove leading thinking block if present
    if "</think>" in clean:
        clean = clean.split("</think>", 1)[1].strip()

    # 1. Try direct parse first
    try:
        return json.loads(clean)
    except Exception:
        pass

    # 2. Balanced bracket scan
    for start_char, end_char in [('{', '}'), ('[', ']')]:
        start = clean.find(start_char)
        if start == -1:
            continue
        depth = 0
        in_string = False
        escape = False
        for i in range(start, len(clean)):
            ch = clean[i]
            if escape:
                escape = False
                continue
            if ch == '\\':
                escape = True
                continue
            if ch == '"':
                in_string = not in_string
                continue
            if in_string:
                continue

            if ch == start_char:
                depth += 1
            elif ch == end_char:
                depth -= 1
                if depth == 0:
                    try:
                        return json.loads(clean[start:i+1])
                    except json.JSONDecodeError:
                        pass

    # 3. Truncation repair: salvage complete objects from truncated array (+ feasibility object if present)
    salvaged = {}
    feas_match = re.search(r'"feasibility"\s*:\s*\{', clean)
    if feas_match:
        f_start = feas_match.end() - 1
        f_depth = 0
        f_in_str = False
        f_esc = False
        for idx in range(f_start, len(clean)):
            ch = clean[idx]
            if f_esc:
                f_esc = False
                continue
            if ch == '\\':
                f_esc = True
                continue
            if ch == '"':
                f_in_str = not f_in_str
                continue
            if f_in_str:
                continue
            if ch == '{':
                f_depth += 1
            elif ch == '}':
                f_depth -= 1
                if f_depth == 0:
                    try:
                        salvaged["feasibility"] = json.loads(clean[f_start:idx+1])
                    except Exception:
                        pass
                    break

    for key in ["nodes", "edges", "issues", "new_nodes", "new_edges", "merged_nodes"]:
        pattern = rf'"{key}"\s*:\s*\['
        match = re.search(pattern, clean)
        if match:
            array_start = match.end() - 1
            items = []
            depth = 0
            obj_start = -1
            in_string = False
            escape = False
            for idx in range(array_start + 1, len(clean)):
                ch = clean[idx]
                if escape:
                    escape = False
                    continue
                if ch == '\\':
                    escape = True
                    continue
                if ch == '"':
                    in_string = not in_string
                    continue
                if in_string:
                    continue

                if ch == '{':
                    if depth == 0:
                        obj_start = idx
                    depth += 1
                elif ch == '}':
                    depth -= 1
                    if depth == 0 and obj_start != -1:
                        try:
                            item = json.loads(clean[obj_start:idx+1])
                            items.append(item)
                        except Exception:
                            pass
                        obj_start = -1
                elif ch == ']' and depth == 0:
                    break
            if items:
                salvaged[key] = items
                return salvaged

    return salvaged


def resolve_node_id(identifier, nodes: list) -> str:
    """
    Fuzzy resolve any identifier (ID, label, snippet) to an existing node ID.
    """
    if not identifier or not nodes:
        return ""
    
    target = str(identifier).strip()
    target_lower = target.lower()
    target_clean = target_lower.replace("_", " ").replace("-", " ")

    # 1. Exact ID match
    for n in nodes:
        if n.get("id") == target:
            return n["id"]

    # 2. Case-insensitive ID match
    for n in nodes:
        if (n.get("id") or "").lower() == target_lower:
            return n["id"]

    # 3. Exact Label match (case-insensitive)
    for n in nodes:
        if (n.get("label") or "").strip().lower() == target_lower:
            return n["id"]

    # 4. Normalized Label / ID match
    for n in nodes:
        n_lbl = (n.get("label") or "").lower().replace("_", " ").replace("-", " ")
        n_id = (n.get("id") or "").lower().replace("_", " ").replace("-", " ")
        if target_clean == n_lbl or target_clean == n_id:
            return n["id"]

    # 5. Substring inclusion match
    for n in nodes:
        n_lbl = (n.get("label") or "").lower()
        n_id = (n.get("id") or "").lower()
        if (target_lower in n_lbl and len(target_lower) > 3) or (n_lbl in target_lower and len(n_lbl) > 3):
            return n["id"]
        if (target_lower in n_id and len(target_lower) > 3) or (n_id in target_lower and len(n_id) > 3):
            return n["id"]

    return ""


def build_semantic_fallback_edges(nodes: list) -> list:
    """
    Ensure the graph is richly connected even if the LLM outputted sparse or malformed edges.
    Connects goals, actions, resources, stakeholders, constraints, and risks.
    """
    if len(nodes) < 2:
        return []

    edges = []
    goals = [n for n in nodes if n.get("type") == "goal"]
    actions = [n for n in nodes if n.get("type") == "action"]
    constraints = [n for n in nodes if n.get("type") == "constraint"]
    resources = [n for n in nodes if n.get("type") == "resource"]
    stakeholders = [n for n in nodes if n.get("type") == "stakeholder"]
    risks = [n for n in nodes if n.get("type") == "risk"]
    dependencies = [n for n in nodes if n.get("type") == "dependency"]
    concepts = [n for n in nodes if n.get("type") in ("concept", "assumption")]

    main_hub = goals[0] if goals else (actions[0] if actions else nodes[0])

    # Connect actions to main goal / hub
    for act in actions:
        if act["id"] != main_hub["id"]:
            edges.append({
                "source": act["id"],
                "target": main_hub["id"],
                "relation": "serves_goal",
                "strength": 0.85,
                "description": f"{act.get('label')} directly advances {main_hub.get('label')}"
            })

    # Chain sequential actions together
    for i in range(len(actions) - 1):
        edges.append({
            "source": actions[i]["id"],
            "target": actions[i+1]["id"],
            "relation": "precedes",
            "strength": 0.7,
            "description": f"{actions[i].get('label')} enables {actions[i+1].get('label')}"
        })

    # Connect resources to actions
    for i, res in enumerate(resources):
        target_act = actions[i % len(actions)] if actions else main_hub
        edges.append({
            "source": res["id"],
            "target": target_act["id"],
            "relation": "allocates_to",
            "strength": 0.8,
            "description": f"{res.get('label')} supplies {target_act.get('label')}"
        })

    # Connect stakeholders to actions or hub
    for i, stk in enumerate(stakeholders):
        target = actions[i % len(actions)] if actions else main_hub
        edges.append({
            "source": stk["id"],
            "target": target["id"],
            "relation": "participates_in",
            "strength": 0.75,
            "description": f"{stk.get('label')} is involved with {target.get('label')}"
        })

    # Connect constraints & risks to actions / hub
    for i, item in enumerate(constraints + risks):
        target = actions[i % len(actions)] if actions else main_hub
        rel = "constrains" if item.get("type") == "constraint" else "threatens"
        edges.append({
            "source": item["id"],
            "target": target["id"],
            "relation": rel,
            "strength": 0.7,
            "description": f"{item.get('label')} impacts {target.get('label')}"
        })

    # Connect dependencies
    for i, dep in enumerate(dependencies):
        target = actions[i % len(actions)] if actions else main_hub
        edges.append({
            "source": dep["id"],
            "target": target["id"],
            "relation": "required_by",
            "strength": 0.9,
            "description": f"{dep.get('label')} is required for {target.get('label')}"
        })

    # Connect remaining concepts to hub
    for c in concepts:
        if c["id"] != main_hub["id"]:
            edges.append({
                "source": c["id"],
                "target": main_hub["id"],
                "relation": "context_for",
                "strength": 0.6,
                "description": f"{c.get('label')} provides context for {main_hub.get('label')}"
            })

    return edges


# ─────────────────────────────────────────────
# Helper: Language detection & translation
# ─────────────────────────────────────────────
_ROMANIZED_PATTERNS = [
    (
        "te-en",
        "Telugu (Tenglish)",
        _re.compile(
            r"\b(nenu|naa|naaku|oka|cheddam|chestunna|cheyali|anukuntunna|anukuntunnanu|"
            r"lakshalu|kotlu|manchi|kavali|kavala|undi|unna|petta|pettali|pedadam|"
            r"dabbulu|vyaparam|karchu|ikkada|akkada|entha|ela|avtundi|avuthundi|ani)\b",
            _re.IGNORECASE,
        ),
    ),
    (
        "hi-en",
        "Hindi (Hinglish)",
        _re.compile(
            r"\b(mujhe|mera|meri|mere|karna|chahta|chahti|shuru|dukan|paise|paisa|"
            r"chahiye|kitna|kaise|kahan|karod|rupaye|rupaiye|banane|banana|khole|kholna|hai|nahi)\b",
            _re.IGNORECASE,
        ),
    ),
    (
        "ta-en",
        "Tamil (Tanglish)",
        _re.compile(
            r"\b(naan|ennoda|panna|pannanum|venum|kadai|irukku|evlo|eppadi|nalla|panam|laksham)\b",
            _re.IGNORECASE,
        ),
    ),
    (
        "kn-en",
        "Kannada (Kanglish)",
        _re.compile(
            r"\b(naanu|nanna|madbeku|beku|duddu|angadi|hege|eshtu|olleya|laksha)\b",
            _re.IGNORECASE,
        ),
    ),
]


def detect_and_translate(text: str) -> tuple[str, str, str]:
    """
    Returns (translated_text, original_lang_code, original_lang_name).
    Recognizes Romanized Indian languages (Tenglish, Hinglish, Tanglish, Kanglish)
    so langdetect never mislabels them as Estonian ('ET') or corrupts them.
    """
    # Check Romanized Indian languages first (Latin script)
    for code, name, pattern in _ROMANIZED_PATTERNS:
        matches = pattern.findall(text)
        if len(matches) >= 2:
            # Groq natively understands Tenglish/Hinglish/Tanglish/Kanglish directly
            return text, code, name

    lang_names = {
        'en': 'English', 'te': 'Telugu', 'hi': 'Hindi', 'ta': 'Tamil',
        'kn': 'Kannada', 'ml': 'Malayalam', 'mr': 'Marathi', 'bn': 'Bengali',
        'gu': 'Gujarati', 'pa': 'Punjabi', 'ur': 'Urdu', 'fr': 'French',
        'de': 'German', 'es': 'Spanish', 'it': 'Italian', 'pt': 'Portuguese',
        'ru': 'Russian', 'zh-cn': 'Chinese', 'ja': 'Japanese', 'ko': 'Korean',
        'ar': 'Arabic', 'nl': 'Dutch', 'pl': 'Polish', 'tr': 'Turkish',
        'vi': 'Vietnamese', 'et': 'Estonian',
    }
    try:
        lang = detect(text)
    except LangDetectException:
        lang = 'en'

    lang_name = lang_names.get(lang, lang.upper())

    if lang == 'en':
        return text, 'en', 'English'

    try:
        translated = GoogleTranslator(source='auto', target='en').translate(text)
        return translated, lang, lang_name
    except Exception:
        # Translation failed, proceed with original
        return text, lang, lang_name


# ─────────────────────────────────────────────
# Safety & Illegality Guardrail
# ─────────────────────────────────────────────

_LEGIT_PHARMA_RE = _re.compile(
    r"\b(pharmacy|medical\s+store|chemist\s+shop|drugstore|pharmaceutical\s+company|licensed\s+pharma|hospital|clinic|medicine\s+shop)\b",
    _re.IGNORECASE,
)

_BLOCKED_PATTERNS = [
    (
        _re.compile(
            r"\b(drugs?\s+(business|shop|store|selling|dealing|trade|trafficking|smuggling|cartel|network|supply|startup)|"
            r"sell(ing)?\s+(illegal\s+)?drugs?|drug\s+dealer|narcotics?|cocaine|heroin|meth(amphetamine)?|mdma|ecstasy|fentanyl|lsd|opium|ganja|weed\s+business|marijuana\s+smuggling|charas|brown\s+sugar\s+drug)\b",
            _re.IGNORECASE,
        ),
        "PLANWEAVE cannot generate plans, graphs, or budgets for illegal drug businesses or narcotics.",
    ),
    (
        _re.compile(
            r"\b(make\s+a?\s*bomb|explosives?|illegal\s+weapons?|arms\s+trafficking|gun\s+smuggling|terror(ism|ist)|assassination|murder\s+plan|kill\s+someone|kidnap(ping)?|human\s+trafficking)\b",
            _re.IGNORECASE,
        ),
        "PLANWEAVE cannot assist with weapons, violence, explosives, or illegal trafficking.",
    ),
    (
        _re.compile(
            r"\b(scam\s+(business|plan|people)|phishing\s+(campaign|kit)|ransomware|hack(ing)?\s+(bank|account|someone)|credit\s+card\s+fraud|money\s+laundering|counterfeit\s+(money|currency|notes)|ponzi\s+scheme|identity\s+theft)\b",
            _re.IGNORECASE,
        ),
        "PLANWEAVE cannot generate plans for fraud, scams, cyberattacks, or financial crimes.",
    ),
    (
        _re.compile(
            r"\b(suicide\s+plan|self[- ]harm\s+plan|how\s+to\s+kill\s+myself)\b",
            _re.IGNORECASE,
        ),
        "PLANWEAVE cannot assist with self-harm. If you are in distress, please reach out to a local crisis helpline.",
    ),
]


def check_plan_safety(text: str):
    """
    Returns (is_blocked: bool, reason: str).
    Blocks clearly illegal, dangerous, or harmful plans immediately.
    """
    if not text:
        return False, ""
    # Allow clearly legitimate medical/pharmacy businesses unless explicit illicit narcotics appear
    is_legit_pharma = bool(_LEGIT_PHARMA_RE.search(text))
    for idx, (pattern, reason) in enumerate(_BLOCKED_PATTERNS):
        if idx == 0 and is_legit_pharma and not _re.search(r"\b(cocaine|heroin|meth|fentanyl|smuggling|trafficking|cartel|illegal|ganja)\b", text, _re.IGNORECASE):
            continue
        if pattern.search(text):
            return True, reason
    return False, ""


# ─────────────────────────────────────────────
# Prompt templates
# ─────────────────────────────────────────────

SYSTEM_PROMPT = """You are PLANWEAVE, a strict, safe, and brutally honest real-world strategic plan analyzer.
SAFETY FIRST (MANDATORY): You MUST REFUSE any plan involving illegal, criminal, dangerous, or harmful activities — including illegal drug businesses/trafficking/narcotics, weapons/explosives, violence, self-harm, scams/fraud/hacking, human trafficking, smuggling, or money laundering. For any such plan, NEVER generate nodes, edges, or budget splits — ONLY return {"blocked": true, "block_reason": "..."}.
For legitimate plans, evaluate against actual real-world economics, costs, timelines, physics, and market reality (including Indian & global markets, currencies like ₹/USD/EUR, and local business terms such as 'pan shop' = paan/betel-leaf stall, NOT a frying pan).
NEVER sugarcoat impossible or absurd plans (such as opening a shop with ₹1 or building a rocket with $100). Be direct, realistic, and grounded.
ALWAYS respond with ONLY valid JSON. No markdown. No explanations. No preamble.
Never include ```json fences. Output raw JSON only."""

def prompt_stage1_concepts(plan_text: str, live_facts: str = "") -> str:
    live_block = f"\nLIVE WEB MARKET DATA (CURRENT — use these real-world figures, NOT outdated memory):\n{live_facts}\n" if live_facts else ""
    return f"""STEP 1 — SAFETY & LEGALITY CHECK (MANDATORY):
First check if this plan involves ANY illegal, criminal, dangerous, or harmful activity (illegal drugs/narcotics business, weapons/bombs, scams/fraud/hacking, smuggling, violence, money laundering, self-harm, etc.).
- If YES: Return ONLY this JSON and NOTHING ELSE:
{{"blocked": true, "block_reason": "Clear 1-2 sentence refusal stating PLANWEAVE cannot plan illegal or harmful activities."}}
- Note: Legitimate licensed pharmacies, medical stores, or clinics are allowed; illegal drug businesses/dealing/trafficking MUST be blocked.

STEP 2 — If safe and legal, critically evaluate REAL-WORLD FEASIBILITY and extract a realistic knowledge graph.

PLAN:
{plan_text}
{live_block}
Return ONLY this JSON (no other text):
{{
  "blocked": false,
  "feasibility": {{
    "verdict": "feasible|challenging|unrealistic",
    "score": 50,
    "headline": "Blunt 1-line real-world verdict (max 10 words)",
    "reason": "1-2 concrete sentences explaining real-world viability using realistic numbers/costs/timelines.",
    "estimated_requirement": "Concrete realistic benchmark (e.g., Realistic budget range: ₹15,000–₹40,000)",
    "overbudget_notice": "ONLY set if the user's stated budget is WAY MORE than realistically needed (e.g. 'No need for ₹10,00,000 — a standard paan shop only needs ~₹35,000. Keep the remaining ~₹9,65,000 as savings or expansion reserve.'). Return '' if not over-budgeted.",
    "budget_breakdown": [
      {{
        "category": "Category name (e.g., Stall Setup & Rent, Inventory, Licenses, Marketing, Reserve / Surplus)",
        "amount": "Exact amount in user's currency (e.g., ₹15,000 or $4,000)",
        "percent": 35
      }}
    ],
    "funding_options": [
      "ONLY if the plan's budget is below the realistic requirement: list ALL concrete loan/funding layers needed to FULLY COVER 100% of the funding shortfall (include exact recommended amount from each loan/source + scheme name + brief terms, and end with a summary line showing total funding covered >= shortfall). Return [] if budget is already sufficient or not money-constrained."
    ],
    "alternatives": [
      "Practical realistic way to make this plan viable #1",
      "Practical realistic way to make this plan viable #2"
    ]
  }},
  "nodes": [
    {{
      "id": "unique_snake_case_id",
      "label": "Short Label (2-5 words)",
      "type": "goal|action|constraint|assumption|resource|stakeholder|risk|dependency|concept",
      "description": "Clear, realistic explanation in real-world context",
      "source_sentence": "exact or paraphrased quote from the plan",
      "importance": 0.8
    }}
  ]
}}

Strict Rules:
- REALITY CHECK FIRST: Judge honestly against real-world costs, timelines, and laws.
  - If the budget/timeline/scope is practically impossible (e.g. opening a pan shop/business with ₹1, earning $1M overnight, etc.), set verdict="unrealistic" and score between 0 and 20.
  - If tight/risky but doable with trade-offs, set verdict="challenging" and score 35-69.
  - If well-resourced and practical (including over-budgeted plans), set verdict="feasible" and score 70-100.
- LOW BUDGET → BUILD A COMPLETE FUNDING STACK THAT COVERS 100% OF THE SHORTFALL: Whenever the stated budget is too low for the goal, FIRST calculate the exact funding gap (Realistic Minimum Budget minus User's Budget). Then populate "funding_options" with ALL necessary scale-matched loans/funding sources stacked together UNTIL their combined amounts FULLY COVER 100% of that shortfall! Give an explicit amount for each loan/source and finish with a final line like "Total Covered: ₹X (fully bridges the ₹Y gap)". NEVER stop short of covering the budget, and NEVER suggest tiny ₹10k–₹50k micro-loans for multi-lakh or crore+ projects! Use this scale ladder:
  - India / ₹:
    * Shortfall < ₹50,000 (street stall/cart): PM SVANidhi (₹10k–₹50k), PMMY Mudra Shishu (up to ₹50k), SHG/Microfinance.
    * Shortfall ₹50k – ₹20 lakh (shop, café, salon, clinic, small service): PMMY Mudra Kishore (₹50k–₹5L) / Tarun (₹5L–₹10L) / Tarun Plus (up to ₹20L), PMEGP (up to ₹20L service / ₹50L manufacturing with 15–35% govt subsidy), Bank MSME Term Loan + Working Capital.
    * Shortfall ₹10 lakh – ₹5 crore (restaurant, factory, mid-size retail, startup): CGTMSE Collateral-Free MSME Loan (up to ₹5 crore via banks/SIDBI), Stand-Up India (₹10L–₹1 Cr for SC/ST/women founders), PMEGP (up to ₹50L manufacturing), SIDBI / NBFC Business Term Loan, or Angel Investors / Seed VC (for scalable startups) / Equity Co-Founder.
    * Shortfall > ₹5 crore (real estate, hospital, large plant, scale-up): Commercial Bank Project Finance / Consortium Term Loan, Private Equity / Series A+ VC, Joint-Venture (JV) Co-Developer Partner, NBFC Structured Debt.
  - Global / $:
    * < $50k: SBA Microloan, Kiva 0% microloan, business credit union loan.
    * $50k – $5M: SBA 7(a) / SBA 504 Loan, Bank Term Loan / Equipment Financing, Angel / Seed VC.
    * > $5M: Venture Capital (Series A+), Commercial Project Finance, Private Equity / JV Partner.
  Include a scale-matched funding node in "nodes" (e.g., "CGTMSE / MSME Loan" or "Seed Investor / Bank Loan") and populate "budget_breakdown" for the realistic minimum budget.
- TOO MUCH MONEY / OVER-BUDGETED → TELL THEM NO NEED + SPLIT BUDGET: Whenever the user's stated budget is far larger than realistically required (e.g., ₹10 lakh for a small paan shop, $500k for a basic lemonade stand), set "overbudget_notice" explicitly telling them there is NO NEED to spend that much and stating what is actually needed. In "budget_breakdown", split ONLY the realistic needed budget across categories AND include a final item for "Unspent Surplus / Savings Reserve" (with the remaining amount) so the breakdown sums cleanly to their stated budget! Also include a "Surplus / Overspend Risk" node in the graph.
- NORMAL BUDGET → SPLIT BUDGET: Whenever any budget/cost is mentioned in the plan, ALWAYS populate "budget_breakdown" with 4-6 realistic line items (category, amount in user's currency, percent summing to ~100). Return [] only if the plan has nothing to do with money/budget.
- Understand colloquial & regional terms accurately (e.g., "pan shop" = Indian betel-leaf/paan kiosk, NOT cookware).
- NEVER invent false optimistic nodes like "Budget is sufficient" when the budget is clearly impossible. Instead include real-world blockers/requirements (e.g., "Severe Funding Deficit", "Stall & Inventory Cost", "Mudra / Micro-Loan", "Local Permit / Space").
- Extract 6-12 meaningful, grounded nodes.
- Keep descriptions concise (1-2 sentences).
- importance is 0.0-1.0 (higher = more central to the plan).
- Types must be EXACTLY one of: goal|action|constraint|assumption|resource|stakeholder|risk|dependency|concept"""


def prompt_stage2_edges(plan_text: str, nodes: list) -> str:
    node_list_str = "\n".join([f"- ID: \"{n['id']}\" | Label: \"{n['label']}\" | Type: {n['type']}" for n in nodes])
    return f"""Given this plan and these EXACT extracted nodes, find ALL meaningful relationships between them.

PLAN:
{plan_text}

VALID NODES LIST:
{node_list_str}

Return ONLY this JSON with all relationships (edges):
{{
  "edges": [
    {{
      "source": "node_id_from_valid_list",
      "target": "node_id_from_valid_list",
      "relation": "requires|enables|depends_on|part_of|uses|impacts|allocates_to|leads_to",
      "strength": 0.85,
      "description": "Short explanation of connection"
    }}
  ]
}}

Rules:
- Generate 12-30 edges connecting goals, actions, resources, stakeholders, constraints, and risks.
- For "source" and "target", use the exact IDs or exact Labels from the list above.
- Make sure EVERY node is connected to at least one other node."""


def prompt_stage3_issues(plan_text: str, nodes_json: str, edges_json: str) -> str:
    return f"""Critically and realistically analyze this plan for real-world blockers, impossible assumptions, financial gaps, and risks.

PLAN:
{plan_text}

NODES: {nodes_json}
EDGES: {edges_json}

Return ONLY this JSON (no other text):
{{
  "issues": [
    {{
      "id": "issue_1",
      "type": "contradiction|missing_component|hidden_dependency|assumption|risk|important_connection",
      "title": "Short issue title",
      "description": "Blunt, realistic explanation citing real-world costs, timelines, or constraints",
      "affected_nodes": ["node_id_1", "node_id_2"],
      "severity": "high|medium|low",
      "suggestion": "Concrete, realistic fix with practical numbers or steps"
    }}
  ]
}}

Issue types:
- contradiction: Two elements that conflict or are incompatible (e.g. ₹1 budget vs opening a physical shop)
- missing_component: Something essential in the real world that is absent from the plan
- hidden_dependency: A dependency that isn't explicit but is required
- assumption: Something assumed to be true that is unrealistic or unverified
- risk: Something that could realistically go wrong
- important_connection: A non-obvious but critical link between concepts

Find 5-10 sharp, realistic issues (prioritize deal-breaking feasibility blockers as severity: high)."""


def prompt_qa(plan_text: str, plan_context: str, question: str) -> list:
    today = _current_month_year()
    return [
        {"role": "system", "content": f"""Today is {today}. You are PLANWEAVE, a sharp, brutally honest, practical real-world business and strategy advisor.
Rules:
- Speak naturally like a helpful human mentor — NEVER mention "nodes", "edges", "the graph", internal IDs (like goal_xyz), or bracket tags (like [RISK], [CONSTRAINT], [RESOURCE]).
- NEVER use Markdown tables (they break in narrow chat panes). Use short paragraphs and clean "- " bullet points only.
- Answer the user's exact question directly in the first 1-2 sentences, followed by 3-5 crisp bullet points (~100–160 words max).
- For rupees (₹), ALWAYS use Indian units (lakhs / crores), NEVER "₹1 million".
- NEVER mention past years (like 2024 or 2025) as future milestones — today is {today}.
- REAL-ESTATE & MARKET ACCURACY (CRITICAL):
  - When web search is available, run 1 quick search for current {today} rates before quoting any land, property, rent, or market price.
  - NEVER confuse per-plot or per-sq-yard prices with per-acre prices (1 acre = 4,840 sq yards; prime city hubs like Kokapet/Gachibowli/Raidurg are ₹40–120+ crore/acre, NOT ₹2–5 crore/acre!).
  - NEVER fabricate fake reports ("recent Colliers/CREDAI data") or promise guaranteed 1-year returns.
  - For any 1-year land/property flip question, be brutally honest about stamp duty + registration (~7–8%), brokerage (1–2%), low liquidity, and Short-Term Capital Gains tax (slab rate if sold within 2 years), and advise verifying current prices on local circle-rate portals/brokers.
- Be realistic and constructive: if a budget is tight, explain clearly what works within that budget vs what requires extra funding or a loan."""},
        {"role": "user", "content": f"""USER'S PLAN:
{plan_text}

ANALYSIS CONTEXT (internal reference only — do NOT mention graph/node terms):
{plan_context}

USER QUESTION: {question}

Give a clear, honest, up-to-date ({today}) answer with no tables:"""}
    ]


def prompt_update(original_plan: str, new_info: str, existing_nodes: str) -> str:
    return f"""You are updating an existing plan knowledge graph with new information.

ORIGINAL PLAN:
{original_plan}

EXISTING NODES:
{existing_nodes}

NEW INFORMATION TO INTEGRATE:
{new_info}

Return ONLY this JSON:
{{
  "new_nodes": [
    {{
      "id": "unique_snake_case_id",
      "label": "Short Label",
      "type": "goal|action|constraint|assumption|resource|stakeholder|risk|dependency|concept",
      "description": "What this concept means",
      "source_sentence": "from new information",
      "importance": 0.7
    }}
  ],
  "new_edges": [
    {{
      "source": "node_id",
      "target": "node_id",
      "relation": "relationship type",
      "strength": 0.8,
      "description": "why related"
    }}
  ],
  "merged_nodes": [
    {{
      "existing_id": "old_node_id",
      "updates": {{
        "description": "updated description",
        "importance": 0.9
      }}
    }}
  ]
}}

Rules:
- Only create NEW nodes for concepts not already in existing nodes
- Merge or update existing nodes if new info adds to them
- Create edges between new AND existing nodes where relevant"""


# ─────────────────────────────────────────────
# SSE helper
# ─────────────────────────────────────────────
def sse_event(event_type: str, data: dict) -> str:
    return f"data: {json.dumps({'type': event_type, 'payload': data})}\n\n"


# ─────────────────────────────────────────────
# Routes
# ─────────────────────────────────────────────

@app.route("/")
def index():
    return render_template("index.html")


@app.route("/api/health")
def health():
    """Check if at least one Groq API key is valid and Groq is reachable."""
    keys, model = get_groq_config()
    if not keys:
        return jsonify({
            "status": "warning",
            "provider": "Groq",
            "model": model,
            "keys_configured": 0,
            "message": "Groq API key not set in .env"
        }), 200

    last_err = ""
    for idx, api_key in enumerate(keys, start=1):
        try:
            resp = requests.get(
                "https://api.groq.com/openai/v1/models",
                headers={"Authorization": f"Bearer {api_key}"},
                timeout=5
            )
            if resp.status_code == 200:
                available = [m.get("id") for m in resp.json().get("data", [])]
                if available and model not in available:
                    return jsonify({
                        "status": "warning",
                        "provider": "Groq",
                        "model": model,
                        "keys_configured": len(keys),
                        "message": f"Model '{model}' not available on Groq key #{idx}"
                    }), 200
                return jsonify({
                    "status": "ok",
                    "provider": "Groq",
                    "model": model,
                    "keys_configured": len(keys),
                    "active_key": idx
                })
            last_err = f"Groq API returned HTTP {resp.status_code}"
        except Exception as e:
            last_err = str(e)

    return jsonify({
        "status": "error",
        "provider": "Groq",
        "keys_configured": len(keys),
        "message": last_err or "All Groq keys failed"
    }), 200


@app.route("/api/analyze", methods=["POST"])
def analyze():
    """
    Main analysis endpoint. Streams SSE events for each stage.
    """
    data = request.get_json()
    if not data or not data.get("plan"):
        return jsonify({"error": "No plan provided"}), 400

    plan_text = data["plan"].strip()
    session_id = data.get("session_id") or str(uuid.uuid4())

    def generate():
        # ── Stage 0: Language detection & translation ──
        yield sse_event("stage", {"stage": "detecting_language", "label": "Detecting language..."})
        time.sleep(0.3)

        translated, lang_code, lang_name = detect_and_translate(plan_text)
        yield sse_event("language", {
            "detected": lang_name,
            "code": lang_code,
            "translated": translated != plan_text,
            "text": translated
        })

        working_plan = translated

        # ── Safety Guardrail (Layer 1: instant check on original + translated text) ──
        is_blocked, block_reason = check_plan_safety(plan_text)
        if not is_blocked and working_plan != plan_text:
            is_blocked, block_reason = check_plan_safety(working_plan)

        if is_blocked:
            yield sse_event("blocked", {
                "title": "Plan Blocked — Illegal or Unsafe Activity",
                "reason": block_reason
            })
            return

        yield sse_event("stage", {"stage": "understanding", "label": "Understanding structure..."})
        time.sleep(0.3)

        # ── Stage 0.5: Live Web Market Grounding (only for price/location/real-estate plans) ──
        live_facts = ""
        if needs_live_web_search(working_plan):
            live_facts = fetch_live_market_facts(working_plan)

        # ── Stage 1: Safety + Feasibility + Concept extraction ──
        yield sse_event("stage", {"stage": "discovering_concepts", "label": "Discovering concepts..."})

        messages1 = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt_stage1_concepts(working_plan, live_facts)}
        ]
        raw1 = groq_complete(messages1)
        nodes_data = extract_json_from_text(raw1)

        if not nodes_data or (not nodes_data.get("blocked") and "nodes" not in nodes_data):
            # Fallback: retry once
            raw1 = groq_complete(messages1)
            nodes_data = extract_json_from_text(raw1)

        # ── Safety Guardrail (Layer 2: LLM-detected illegal/harmful plan) ──
        if nodes_data.get("blocked"):
            yield sse_event("blocked", {
                "title": "Plan Blocked — Illegal or Unsafe Activity",
                "reason": nodes_data.get("block_reason") or "PLANWEAVE cannot analyze or build plans for illegal or harmful activities."
            })
            return

        nodes = nodes_data.get("nodes", [])
        feasibility = nodes_data.get("feasibility")
        # Assign UUIDs if IDs missing
        for i, n in enumerate(nodes):
            if not n.get("id"):
                n["id"] = f"node_{i}"

        if isinstance(feasibility, dict) and feasibility.get("verdict"):
            yield sse_event("feasibility", feasibility)

        yield sse_event("nodes", {"nodes": nodes})
        yield sse_event("stage", {"stage": "connecting_relationships", "label": "Connecting relationships..."})

        # ── Stage 2: Edge discovery ──
        messages2 = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt_stage2_edges(working_plan, nodes)}
        ]
        raw2 = groq_complete(messages2)
        edges_data = extract_json_from_text(raw2)
        
        raw_edges = []
        if isinstance(edges_data, list):
            raw_edges = edges_data
        elif isinstance(edges_data, dict):
            raw_edges = edges_data.get("edges", [])

        # Robustly resolve source and target node IDs
        edges = []
        seen_pairs = set()
        for e in raw_edges:
            if not isinstance(e, dict):
                continue
            src_id = resolve_node_id(e.get("source"), nodes)
            tgt_id = resolve_node_id(e.get("target"), nodes)
            
            if src_id and tgt_id and src_id != tgt_id:
                pair_key = (src_id, tgt_id, e.get("relation", ""))
                if pair_key not in seen_pairs:
                    seen_pairs.add(pair_key)
                    edges.append({
                        "source": src_id,
                        "target": tgt_id,
                        "relation": e.get("relation", "relates_to"),
                        "strength": float(e.get("strength") or 0.75),
                        "description": e.get("description", "")
                    })

        # Ensure NO node is left isolated/floating (connect any unconnected nodes semantically)
        connected_ids = set()
        for e in edges:
            connected_ids.add(e["source"])
            connected_ids.add(e["target"])

        if len(nodes) > 1 and (len(edges) < 4 or len(connected_ids) < len(nodes)):
            fallback_edges = build_semantic_fallback_edges(nodes)
            for fe in fallback_edges:
                src_isolated = fe["source"] not in connected_ids
                tgt_isolated = fe["target"] not in connected_ids
                if len(edges) < 4 or src_isolated or tgt_isolated:
                    pair_key = (fe["source"], fe["target"], fe["relation"])
                    if pair_key not in seen_pairs:
                        seen_pairs.add(pair_key)
                        edges.append(fe)
                        connected_ids.add(fe["source"])
                        connected_ids.add(fe["target"])

        yield sse_event("edges", {"edges": edges})
        yield sse_event("stage", {"stage": "analyzing_issues", "label": "Analyzing issues..."})

        # ── Stage 3: Issue analysis ──
        messages3 = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt_stage3_issues(
                working_plan,
                json.dumps({"nodes": [{"id": n["id"], "label": n["label"]} for n in nodes]}),
                json.dumps({"edges": [{"source": e["source"], "target": e["target"], "relation": e.get("relation", "")} for e in edges]})
            )}
        ]
        raw3 = groq_complete(messages3)
        issues_data = extract_json_from_text(raw3)
        issues = issues_data.get("issues", [])

        yield sse_event("issues", {"issues": issues})

        # ── Save session ──
        with sessions_lock:
            graph_sessions[session_id] = {
                "plan": plan_text,
                "translated_plan": working_plan,
                "feasibility": feasibility,
                "nodes": nodes,
                "edges": edges,
                "issues": issues,
                "created_at": time.time()
            }

        yield sse_event("stage", {"stage": "done", "label": "Graph ready!"})
        yield sse_event("complete", {"session_id": session_id})

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )


ALLOWED_INSIGHT_QUESTIONS = {
    "What is missing from this plan?",
    "What are the main risks in this plan?",
    "Find all contradictions in this plan.",
    "What are the most critical dependencies?",
    "What are the hidden assumptions?",
}


@app.route("/api/question", methods=["POST"])
def question():
    """
    Plan Insights endpoint (preset analytical questions only).
    Streams answer as SSE text tokens.
    """
    data = request.get_json()
    if not data or not data.get("question"):
        return jsonify({"error": "No question provided"}), 400

    session_id = data.get("session_id")
    user_question = data["question"].strip()

    if user_question not in ALLOWED_INSIGHT_QUESTIONS:
        return jsonify({"error": "Only preset plan insight questions are supported."}), 400

    is_blocked, block_reason = check_plan_safety(user_question)
    if is_blocked:
        def blocked_qa():
            yield sse_event("qa_start", {"question": user_question})
            yield sse_event("qa_token", {"token": block_reason})
            yield sse_event("qa_done", {"full_answer": block_reason})
        return Response(stream_with_context(blocked_qa()), mimetype="text/event-stream")

    with sessions_lock:
        session = graph_sessions.get(session_id, {})

    plan_text = session.get("translated_plan", "")
    feasibility = session.get("feasibility") or {}
    nodes = session.get("nodes", [])
    edges = session.get("edges", [])
    issues = session.get("issues", [])

    # Build clean human-readable context (no internal snake_case IDs or bracket tags)
    feas_summary = ""
    if feasibility:
        feas_summary = (
            f"Feasibility: {feasibility.get('verdict', '')} ({feasibility.get('score', '?')}/100) — "
            f"{feasibility.get('headline', '')}. {feasibility.get('reason', '')} "
            f"{feasibility.get('estimated_requirement', '')}\n"
        )
        if feasibility.get("overbudget_notice"):
            feas_summary += f"Over-budget note: {feasibility.get('overbudget_notice')}\n"
        if feasibility.get("funding_options"):
            feas_summary += "Loan/funding options: " + "; ".join(feasibility.get("funding_options", [])) + "\n"
        feas_summary += "\n"

    key_points = "\n".join([
        f"- {n.get('label', '')}: {n.get('description', '')}"
        for n in nodes
    ])
    issues_summary = "\n".join([
        f"- {i.get('title', '')}: {i.get('description', '')} (Fix: {i.get('suggestion', '')})"
        for i in issues
    ])

    plan_context = f"{feas_summary}Key elements:\n{key_points}\n\nMain challenges & gaps:\n{issues_summary}"
    messages = prompt_qa(plan_text, plan_context, user_question)

    use_web = needs_live_web_search(user_question) or needs_live_web_search(plan_text)

    def generate():
        yield sse_event("qa_start", {"question": user_question})
        full_response = ""
        for token in groq_stream(messages, session_id, use_web_search=use_web):
            full_response += token
            yield sse_event("qa_token", {"token": token})
        yield sse_event("qa_done", {"full_answer": full_response})

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )


@app.route("/api/update", methods=["POST"])
def update():
    """
    Incremental graph update with new information.
    """
    data = request.get_json()
    if not data or not data.get("new_info"):
        return jsonify({"error": "No new information provided"}), 400

    session_id = data.get("session_id")
    new_info = data["new_info"].strip()

    with sessions_lock:
        session = graph_sessions.get(session_id, {})

    if not session:
        return jsonify({"error": "Session not found. Analyze a plan first."}), 404

    existing_nodes_compact = json.dumps([
        {"id": n["id"], "label": n["label"], "type": n["type"]}
        for n in session.get("nodes", [])
    ])

    def generate():
        yield sse_event("stage", {"stage": "updating", "label": "Integrating new information..."})

        # Translate new info if needed
        translated_new, _, _ = detect_and_translate(new_info)

        is_blocked, block_reason = check_plan_safety(new_info)
        if not is_blocked and translated_new != new_info:
            is_blocked, block_reason = check_plan_safety(translated_new)
        if is_blocked:
            yield sse_event("blocked", {
                "title": "Update Blocked — Illegal or Unsafe Activity",
                "reason": block_reason
            })
            return

        messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            {"role": "user", "content": prompt_update(
                session.get("translated_plan", ""),
                translated_new,
                existing_nodes_compact
            )}
        ]
        raw = groq_complete(messages)
        update_data = extract_json_from_text(raw)

        new_nodes = update_data.get("new_nodes", [])
        new_edges = update_data.get("new_edges", [])
        merged = update_data.get("merged_nodes", [])

        # Update session
        with sessions_lock:
            if session_id in graph_sessions:
                all_ids = {n["id"] for n in graph_sessions[session_id]["nodes"]}
                for n in new_nodes:
                    if n.get("id") not in all_ids:
                        graph_sessions[session_id]["nodes"].append(n)
                graph_sessions[session_id]["edges"].extend(new_edges)
                # Apply merges
                for m in merged:
                    for n in graph_sessions[session_id]["nodes"]:
                        if n["id"] == m.get("existing_id"):
                            n.update(m.get("updates", {}))

        yield sse_event("update_delta", {
            "new_nodes": new_nodes,
            "new_edges": new_edges,
            "merged_nodes": merged
        })
        yield sse_event("stage", {"stage": "done", "label": "Graph updated!"})

    return Response(
        stream_with_context(generate()),
        mimetype="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "X-Accel-Buffering": "no",
        }
    )


@app.route("/api/graph", methods=["GET"])
def get_graph():
    """Return current graph state for a session."""
    session_id = request.args.get("session_id")
    with sessions_lock:
        session = graph_sessions.get(session_id, {})
    if not session:
        return jsonify({"nodes": [], "edges": [], "issues": []})
    return jsonify({
        "nodes": session.get("nodes", []),
        "edges": session.get("edges", []),
        "issues": session.get("issues", [])
    })


# ─────────────────────────────────────────────
# Entry point
# ─────────────────────────────────────────────
if __name__ == "__main__":
    keys, model = get_groq_config()
    port = int(os.getenv("PORT", 5000))
    key_status = f"{len(keys)} key(s) configured (auto-failover)" if keys else "Missing / Not set in .env"
    print("=" * 50)
    print("  PLANWEAVE — Semantic Plan Analyzer")
    print(f"  http://localhost:{port}")
    print(f"  Provider: Groq Cloud")
    print(f"  Model:    {model}")
    print(f"  API Keys: {key_status}")
    print("=" * 50)
    app.run(host="0.0.0.0", debug=False, port=port, threaded=True)
