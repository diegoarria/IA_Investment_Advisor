"""
Contextual Retrieval Engine — Fase 4B (Arthur Contextual Intelligence, see
docs/NUVOS_FINANCIAL_INTELLIGENCE_GRAPH_FASE4A.md).

DELIBERATELY ISOLATED: not wired into chat.py or ai_service.py — that is
Fase 4C, pending separate approval. This module is built and tested on
its own so the retrieval behaviour (what gets fetched, how it's
prioritized/truncated, what it costs to run) can be verified before it
ever touches a real conversation.

Every data source here is an EXISTING service function, reused as-is —
no query or business rule is duplicated:
  - thesis_engine.get_user_current_thesis / get_user_thesis_history
  - thesis_vs_reality_service.compute_quantitative_diff / compute_risks_diff
  - investment_graph_service.get_company_timeline
  - library.get_items_for_ticker (factored out of list_items() for this)
  - vault_links_service.list_links_for_target
  - market_data_service.detect_tickers (entity resolution)

One deliberate exclusion, found during this phase's audit (not assumed
from the Fase 4A design doc): thesis_vs_reality_service.
compute_thesis_vs_reality and thesis_tracker.compute_thesis_review both
call ai_service.generate_thesis_review — a REAL Claude call — on every
invocation. Auto-retrieving that for every chat message that mentions a
ticker would silently double the LLM calls per message, which directly
violates Fase 4's own "no generes resúmenes con IA en cada mensaje" /
costo controlado principle. Only the two PURE, deterministic diffs inside
that module (compute_quantitative_diff, compute_risks_diff — plain
Supabase reads, no AI) are used here.

Mocking convention for tests: every dependency is imported LOCALLY inside
the function that uses it (same convention as thesis_vs_reality_service.py
and thesis_tracker.py) so tests can `unittest.mock.patch` the
fully-qualified source attribute directly.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field
from typing import Optional

logger = logging.getLogger(__name__)

DEFAULT_TOKEN_BUDGET = 2000
_CHARS_PER_TOKEN = 4  # conservative approximation — see FASE4A.md §3

# Per-category hard caps — independent of the token budget, so a single
# category can never dominate the block even when there's budget to spare.
_MAX_PRIOR_VERSIONS = 2
_MAX_NOTES = 3
_MAX_VAULT_LINKS = 3
_MAX_TIMELINE_EVENTS = 5
_MAX_RISK_ITEMS = 3
_MAX_EXTRACT_CHARS = 280   # thesis summaries / note bodies
_MAX_SHORT_EXTRACT_CHARS = 120  # risk explanations, note titles

# Category priority — the order categories are included in when the
# token budget is tight. Lowest-priority categories are dropped FIRST,
# whole, never trimmed mid-sentence (FASE4A.md §3).
_CATEGORY_PRIORITY = (
    "ausencia",
    "thesis_vigente",
    "posicion_actual",
    "valuacion_cambio",
    "riesgos_cambio",
    "notas_guardadas",
    "vault_relaciones",
    "historial_versiones",
    "actividad_reciente",
)

# Intent regexes — same discipline as chat.py's _DEEP_ANALYSIS_RE /
# _UNDERVALUED_SCREENER_RE: cheap, deterministic pattern matching, never
# an LLM call to classify intent.
_THESIS_RECALL_RE = re.compile(
    r"qu[eé] (hab[ií]a pensado|pensaba|opinaba|dec[ií]a)|mi tesis|qu[eé] dije sobre|"
    r"riesgos (que|hab[ií]a) identificad|what (did|had) i (think|say)|my thesis",
    re.IGNORECASE,
)
_CHANGE_SINCE_RE = re.compile(
    r"qu[eé] (ha cambiado|cambi[oó])|c[oó]mo ha evolucionado|desde que (analic[eé]|investigu[eé]|vi)|"
    r"ha cambiado algo|what('s| has) changed|how has .* evolved|since i (analyzed|looked at)",
    re.IGNORECASE,
)
_PORTFOLIO_IMPACT_RE = re.compile(
    r"mi (exposici[oó]n|posici[oó]n)|c[oó]mo (me )?afecta|c[oó]mo afectan|"
    r"my (exposure|position)|how does this affect",
    re.IGNORECASE,
)
_NOTES_RECALL_RE = re.compile(
    r"mis notas|qu[eé] guard[eé]|an[aá]lisis anterior|investigaci[oó]n anterior|lo que guard[eé]|"
    r"my notes|what i saved|previous (research|analysis)",
    re.IGNORECASE,
)
_ACTIVITY_RE = re.compile(
    r"qu[eé] (pas[oó]|eventos)|historial de|actividad reciente|what happened|recent activity",
    re.IGNORECASE,
)


@dataclass
class ContextualRetrievalResult:
    prompt_block: Optional[str] = None
    categories_queried: list[str] = field(default_factory=list)
    items_returned: dict[str, int] = field(default_factory=dict)
    estimated_tokens: int = 0
    truncated: bool = False
    latency_ms: float = 0.0
    errors: list[str] = field(default_factory=list)

    def to_diagnostics(self) -> dict:
        """The exact shape proposed for llm_usage_log.retrieval_meta
        (migration 134, prepared not applied) — diagnostic-only, never
        the retrieved content itself. Not written anywhere yet (that is
        Fase 4C's job); this proves the shape is ready and bounded."""
        return {
            "categories_queried": list(self.categories_queried),
            "items_returned": dict(self.items_returned),
            "estimated_tokens": self.estimated_tokens,
            "truncated": self.truncated,
            "latency_ms": round(self.latency_ms, 1),
            "errors": list(self.errors),
        }


def resolve_entities(message: str) -> list[str]:
    """Thin wrapper over the EXISTING resolver. Deliberately NOT extended
    with chat.py's Finnhub-search fallback (_resolve_ticker_via_search):
    that helper lives in the route layer and is tied to a different,
    narrower intent (Premium deep-analysis fundamentals) — importing it
    here would make a service module depend on a route module, and it
    isn't needed for this engine to behave correctly. detect_tickers()
    already returns [] on no match, which is exactly "don't force a
    resolution when the query is ambiguous"."""
    from app.services.market_data_service import detect_tickers

    return detect_tickers(message)


def _truncate(text: Optional[str], max_chars: int = _MAX_EXTRACT_CHARS) -> Optional[str]:
    if not text:
        return text
    text = str(text).strip()
    if len(text) <= max_chars:
        return text
    cut = text[:max_chars].rsplit(" ", 1)[0]
    return (cut if cut else text[:max_chars]) + "…"


def _claim_texts(claims) -> list[str]:
    out = []
    for c in claims or []:
        t = c.get("text") if isinstance(c, dict) else None
        if t:
            out.append(t)
    return out


def _date10(value) -> str:
    return str(value or "")[:10] or "N/D"


# ── Per-category fetchers ───────────────────────────────────────────────
# Each imports its own dependency locally and lets exceptions propagate —
# the orchestrator below is the single place that decides a failed
# category is "unavailable", never a silent wrong answer.

async def _fetch_thesis_vigente(user_id: str, ticker: str) -> Optional[dict]:
    from app.services.research.thesis_engine import get_user_current_thesis
    return await get_user_current_thesis(user_id, ticker)


async def _fetch_historial_versiones(user_id: str, ticker: str, exclude_version: Optional[int]) -> list[dict]:
    from app.services.research.thesis_engine import get_user_thesis_history
    history = await get_user_thesis_history(user_id, ticker)
    if exclude_version is not None:
        history = [h for h in history if h.get("version") != exclude_version]
    return history[:_MAX_PRIOR_VERSIONS]


async def _fetch_notas_guardadas(user_id: str, ticker: str) -> list[dict]:
    from app.api.routes.library import get_items_for_ticker
    return await get_items_for_ticker(user_id, ticker, limit=_MAX_NOTES)


async def _fetch_vault_relaciones(user_id: str, thesis_id: str) -> list[dict]:
    from app.services.vault_links_service import list_links_for_target
    links = await list_links_for_target(user_id, "thesis_version", thesis_id)
    return links[:_MAX_VAULT_LINKS]


async def _fetch_actividad_reciente(user_id: str, ticker: str) -> list[dict]:
    from app.services.investment_graph_service import get_company_timeline
    events, _cursor = await get_company_timeline(user_id, ticker, limit=_MAX_TIMELINE_EVENTS)
    return events


async def _fetch_valuacion_cambio(ticker: str, thesis_created_at: str) -> dict:
    from app.services.research.thesis_vs_reality_service import compute_quantitative_diff
    return await compute_quantitative_diff(ticker, thesis_created_at)


async def _fetch_riesgos_cambio(ticker: str, thesis_created_at: str) -> dict:
    from app.services.research.thesis_vs_reality_service import compute_risks_diff
    return await compute_risks_diff(ticker, thesis_created_at)


def _position_for_ticker(ticker: str, positions: list[dict], quotes: dict[str, dict]) -> Optional[dict]:
    for p in positions or []:
        if (p.get("ticker") or "").upper() == ticker:
            q = (quotes or {}).get(ticker) or {}
            return {
                "ticker": ticker,
                "shares": p.get("shares"),
                "current_price": q.get("c"),
            }
    return None


def _select_categories(message: str, has_position: bool) -> set[str]:
    """No LLM classification — cheap regex intent. thesis_vigente and
    notas_guardadas are the low-cost base set (single, cheap reads)
    attempted whenever a ticker resolves; posicion_actual is free (already
    in memory). Everything else is intent-gated — this is what makes
    "no recuperes todas las categorías en cada mensaje" real rather than
    nominal."""
    selected = {"thesis_vigente", "notas_guardadas", "vault_relaciones"}
    if has_position:
        selected.add("posicion_actual")
    if _THESIS_RECALL_RE.search(message) or _CHANGE_SINCE_RE.search(message):
        selected.add("historial_versiones")
    if _CHANGE_SINCE_RE.search(message):
        selected.add("valuacion_cambio")
        selected.add("riesgos_cambio")
        selected.add("actividad_reciente")
    if _NOTES_RECALL_RE.search(message):
        selected.add("notas_guardadas")
    if _ACTIVITY_RE.search(message):
        selected.add("actividad_reciente")
    if _PORTFOLIO_IMPACT_RE.search(message) and has_position:
        selected.add("posicion_actual")
    return selected


def _priority_rank(category: str) -> int:
    try:
        return _CATEGORY_PRIORITY.index(category)
    except ValueError:
        return len(_CATEGORY_PRIORITY)


def _render_sections(ticker: str, data: dict) -> dict[str, list[str]]:
    """One ticker's collected data -> {category: [rendered lines]}. Pure
    formatting, no truncation-by-budget here (that's the orchestrator's
    job) — only the deterministic per-extract char truncation."""
    sections: dict[str, list[str]] = {}

    thesis = data.get("thesis_vigente")
    if thesis:
        lines = [
            f"- Tu tesis vigente sobre {ticker} (v{thesis.get('version')}, "
            f"creada {_date10(thesis.get('created_at'))}): {_truncate(thesis.get('thesis_summary'))}"
        ]
        risks = _claim_texts(thesis.get("key_risks"))[:3]
        if risks:
            lines.append(f"  Riesgos que identificaste: {'; '.join(risks)}")
        sections["thesis_vigente"] = lines

    position = data.get("posicion_actual")
    if position:
        price_str = f"${position['current_price']}" if position.get("current_price") is not None else "N/D"
        sections["posicion_actual"] = [
            f"- Posición actual en {ticker}: {position.get('shares', 'N/D')} acciones, precio actual {price_str}."
        ]

    valuation = data.get("valuacion_cambio")
    if valuation and valuation.get("available"):
        hist, cur = valuation["historical"], valuation["current"]
        lines = [
            f"- Desde que escribiste tu tesis ({_date10(hist.get('computed_at'))}), el valor justo estimado "
            f"de Nuvos para {ticker} pasó de ${hist.get('intrinsic_value_usd')} a ${cur.get('intrinsic_value_usd')} (hoy)."
        ]
        if valuation.get("model_version_matches") is False:
            lines.append("  (El modelo de valuación cambió entre esas dos fechas — no son directamente comparables.)")
        sections["valuacion_cambio"] = lines

    risks_diff = data.get("riesgos_cambio")
    if risks_diff and risks_diff.get("available"):
        added = risks_diff.get("added") or []
        removed = risks_diff.get("removed") or []
        lines = []
        if added:
            lines.append(
                f"- Riesgos nuevos documentados por Nuvos sobre {ticker} desde tu tesis: "
                + "; ".join(_truncate(r.get("explanation"), _MAX_SHORT_EXTRACT_CHARS) for r in added[:_MAX_RISK_ITEMS])
            )
        if removed:
            lines.append(
                f"- Riesgos que Nuvos ya no documenta sobre {ticker}: "
                + "; ".join(_truncate(r.get("explanation"), _MAX_SHORT_EXTRACT_CHARS) for r in removed[:_MAX_RISK_ITEMS])
            )
        if lines:
            sections["riesgos_cambio"] = lines

    notes = data.get("notas_guardadas") or []
    if notes:
        sections["notas_guardadas"] = [
            f"- Nota guardada el {_date10(n.get('created_at'))} sobre {ticker}: "
            f"{_truncate(n.get('title') or n.get('body'), _MAX_SHORT_EXTRACT_CHARS + 40)}"
            for n in notes
        ]

    vault_links = data.get("vault_relaciones") or []
    linked_titles = [
        (link.get("item") or {}).get("title")
        for link in vault_links if (link.get("item") or {}).get("title")
    ]
    if linked_titles:
        sections["vault_relaciones"] = [
            f"- Nota vinculada a tu tesis de {ticker}: \"{_truncate(t, _MAX_SHORT_EXTRACT_CHARS)}\""
            for t in linked_titles
        ]

    history = data.get("historial_versiones") or []
    if history:
        sections["historial_versiones"] = [
            f"- Versión anterior de tu tesis (v{h.get('version')}, {_date10(h.get('created_at'))}): "
            f"{_truncate(h.get('thesis_summary'), _MAX_SHORT_EXTRACT_CHARS + 40)}"
            for h in history
        ]

    activity = data.get("actividad_reciente") or []
    if activity:
        sections["actividad_reciente"] = [
            f"- Actividad registrada el {_date10(ev.get('occurred_at'))}: {ev.get('event_type')}"
            for ev in activity[:3]
        ]

    if not sections:
        sections["ausencia"] = [f"- No tienes tesis, notas ni posición registrada en Nuvos para {ticker}."]

    return sections


async def gather_context(
    user_id: str,
    message: str,
    positions: Optional[list[dict]] = None,
    quotes: Optional[dict[str, dict]] = None,
    token_budget: int = DEFAULT_TOKEN_BUDGET,
) -> ContextualRetrievalResult:
    """The single entry point. Never raises — every category fetch is
    individually guarded, and a total failure still returns a valid
    (empty) result rather than breaking a caller that awaits this.

    NOT called from chat.py/ai_service.py yet (Fase 4B is deliberately
    isolated) — call this directly in tests/a script to exercise it."""
    start = time.monotonic()
    result = ContextualRetrievalResult()

    tickers = resolve_entities(message)
    if not tickers:
        result.latency_ms = (time.monotonic() - start) * 1000
        return result

    positions = positions or []
    quotes = quotes or {}

    per_ticker_sections: dict[str, dict[str, list[str]]] = {}

    for ticker in tickers:
        data: dict = {}
        position = _position_for_ticker(ticker, positions, quotes)
        categories = _select_categories(message, has_position=bool(position))
        if position:
            data["posicion_actual"] = position

        thesis = None
        if "thesis_vigente" in categories:
            try:
                thesis = await _fetch_thesis_vigente(user_id, ticker)
            except Exception as e:
                result.errors.append(f"thesis_vigente:{ticker}:{type(e).__name__}")
            if thesis:
                data["thesis_vigente"] = thesis
                result.categories_queried.append(f"thesis_vigente:{ticker}")

        async def _safe(coro, cat_name):
            try:
                return await coro
            except Exception as e:
                result.errors.append(f"{cat_name}:{ticker}:{type(e).__name__}")
                return None

        tasks: dict[str, asyncio.Future] = {}
        if thesis and "valuacion_cambio" in categories:
            tasks["valuacion_cambio"] = asyncio.ensure_future(
                _safe(_fetch_valuacion_cambio(ticker, thesis["created_at"]), "valuacion_cambio")
            )
        if thesis and "riesgos_cambio" in categories:
            tasks["riesgos_cambio"] = asyncio.ensure_future(
                _safe(_fetch_riesgos_cambio(ticker, thesis["created_at"]), "riesgos_cambio")
            )
        if "notas_guardadas" in categories:
            tasks["notas_guardadas"] = asyncio.ensure_future(
                _safe(_fetch_notas_guardadas(user_id, ticker), "notas_guardadas")
            )
        if thesis and "vault_relaciones" in categories:
            tasks["vault_relaciones"] = asyncio.ensure_future(
                _safe(_fetch_vault_relaciones(user_id, thesis["id"]), "vault_relaciones")
            )
        if "historial_versiones" in categories:
            exclude_v = thesis.get("version") if thesis else None
            tasks["historial_versiones"] = asyncio.ensure_future(
                _safe(_fetch_historial_versiones(user_id, ticker, exclude_v), "historial_versiones")
            )
        if "actividad_reciente" in categories:
            tasks["actividad_reciente"] = asyncio.ensure_future(
                _safe(_fetch_actividad_reciente(user_id, ticker), "actividad_reciente")
            )

        if tasks:
            fetched = await asyncio.gather(*tasks.values())
            for cat, value in zip(tasks.keys(), fetched):
                if value:
                    data[cat] = value
                    result.categories_queried.append(f"{cat}:{ticker}")

        # Redundancy elimination: a note already surfaced via its explicit
        # vault_links relation to this thesis is dropped from the plain
        # notas_guardadas list so it isn't shown twice.
        if data.get("vault_relaciones") and data.get("notas_guardadas"):
            linked_ids = {
                (link.get("item") or {}).get("id") for link in data["vault_relaciones"]
            }
            data["notas_guardadas"] = [n for n in data["notas_guardadas"] if n.get("id") not in linked_ids]
            if not data["notas_guardadas"]:
                del data["notas_guardadas"]

        per_ticker_sections[ticker] = _render_sections(ticker, data)

    # Global, priority-ordered, deterministic truncation: candidate
    # (ticker, category) chunks are sorted by category priority (ausencia
    # always first/never dropped), and included greedily until the char
    # budget (token_budget * _CHARS_PER_TOKEN) is exhausted. A category
    # that doesn't fit is skipped WHOLE, never cut mid-line.
    max_chars = token_budget * _CHARS_PER_TOKEN
    candidates = [
        (ticker, cat, lines)
        for ticker in tickers
        for cat, lines in per_ticker_sections.get(ticker, {}).items()
    ]
    candidates.sort(key=lambda c: _priority_rank(c[1]))

    included_by_ticker: dict[str, list[tuple[str, list[str]]]] = {}
    used_chars = 0
    truncated = False
    for ticker, cat, lines in candidates:
        chunk_text = "\n".join(lines)
        chunk_chars = len(chunk_text)
        # "ausencia" is always tiny and always included, regardless of
        # budget — it's the one category that must never be silently
        # dropped (declaring absence explicitly is mandatory, FASE4A.md §2.4).
        if cat != "ausencia" and used_chars + chunk_chars > max_chars:
            # Strict priority cutoff (FASE4A.md §3: "se corta en ese
            # orden") — once a category at this priority level doesn't
            # fit, STOP rather than let a smaller, lower-priority category
            # sneak in after it. The one exception is "ausencia", handled
            # above, which always fits anyway.
            truncated = True
            break
        used_chars += chunk_chars
        included_by_ticker.setdefault(ticker, []).append((cat, lines))
        result.items_returned[cat] = result.items_returned.get(cat, 0) + len(lines)

    if not included_by_ticker:
        result.truncated = truncated
        result.latency_ms = (time.monotonic() - start) * 1000
        return result

    blocks = []
    for ticker in tickers:
        cats = included_by_ticker.get(ticker)
        if not cats:
            continue
        cats.sort(key=lambda cl: _priority_rank(cl[0]))
        header = f"## 🧠 CONTEXTO PERSONAL SOBRE {ticker} (de Nuvos, verificado — no inventar nada fuera de esto)"
        body = "\n".join(line for _, lines in cats for line in lines)
        blocks.append(f"{header}\n{body}")

    prompt_block = "\n\n".join(blocks)
    result.prompt_block = prompt_block
    result.estimated_tokens = max(1, round(len(prompt_block) / _CHARS_PER_TOKEN))
    result.truncated = truncated
    result.latency_ms = (time.monotonic() - start) * 1000
    return result
