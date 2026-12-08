import asyncio
import logging
import threading
import time
import httpx
from supabase import create_client, Client, ClientOptions
from app.core.config import settings

log = logging.getLogger(__name__)

_client: Client | None = None
_client_created_at: float = 0.0
# 2026-12-08 (Quality Week audit — live production logs showed "Supabase
# singleton was carrying a user session token — recycling it" immediately
# followed by ANOTHER failed read on the very next call, repeatedly, for
# the same ticker in the same few seconds): run_query/run_auth dispatch
# the actual Supabase call via `asyncio.to_thread`, a REAL OS thread pool —
# so the check-then-act sequence below (read `_client`, decide whether to
# recycle, reassign the global) was never protected against two threads
# racing through it at once. A thread that read the stale/contaminated
# `_client` just before another thread's recycle reassigns the global
# still returns and uses that same stale reference — recycling happened,
# but too late for the request already holding the old one. This lock
# doesn't explain what first contaminates the client (every explicit
# sign_in_with_password/sign_up/refresh_session call already uses the
# separate get_auth_session_client(), audited clean) but it closes a real,
# demonstrated concurrency gap in the recovery path itself.
_client_lock = threading.Lock()
# A process that runs for hours/days on one long-lived Supabase client can
# end up with its underlying HTTP connection pinned to a stale backend node
# (e.g. a lagging PostgREST instance) — confirmed live 2026-09-16: a brand
# new signup's profile row, verified to exist via a fresh, independently-
# created client, was invisible to every query this running process made
# for that same user for several minutes straight (SELECT silently
# returning empty, not an error — the retry logic below can't catch a
# query that "succeeds" with wrong data). Recycling the singleton
# periodically bounds how long any one connection can stay stale, without
# needing every single call site to detect and recover from this itself.
_CLIENT_MAX_AGE_SECONDS = 5 * 60

# auto_refresh_token/persist_session default to True, which assumes ONE
# client per logged-in user — gotrue then caches whatever session was most
# recently saved in a single shared in-memory slot and arms a background
# timer that silently re-refreshes THAT cached session. Since this client is
# a process-wide singleton shared across every concurrent request from every
# user, that produced real cross-user session corruption: one user's
# login/refresh would overwrite the shared slot, and the background timer
# (or another user's /logout call, see logout() in auth.py) would then act
# on the wrong user's session — surfacing as random, rapid, unexplained
# logouts. This backend never relies on the client's own session state
# anyway (tokens are always passed explicitly per request via cookies/
# headers), so both flags are safe — and correct — to disable here.
#
# 2026-12-08 (Quality Week audit, REAL root cause of the "recycling it"/
# "JWT expired" cycle in production): this used to be ONE module-level
# `ClientOptions` instance, reused by every single `create_client()` call
# below (get_supabase()'s own recycle, get_auth_session_client(),
# get_fresh_supabase()). Confirmed directly (test_supabase_singleton_
# concurrency.py): `create_client()` does NOT copy the `options` object it's
# given — `client_a.options is client_b.options` is `True` for every client
# ever created this way, which means `client.options.headers` — the exact
# dict `_client_is_service_role` reads and gotrue's own auth-event listener
# writes to on a real sign-in — was ALSO shared by every one of them. A
# real user logging in through get_auth_session_client() (the "isolated"
# client the 2026-09-26 fix introduced) mutated THIS SAME shared dict,
# which the get_supabase() singleton was reading from the whole time —
# the two clients were never actually isolated from each other, only their
# *object identity* was. Worse: `get_supabase()`'s own "recycle" just calls
# `create_client()` again with this same shared options object, so the
# "freshly recycled" client inherits the still-contaminated dict instead of
# a clean one — demonstrated directly: mutating one client's header and
# then creating a brand new client with the correct service key does NOT
# reset it. A factory function (not a module-level constant) gives every
# single client its OWN independent ClientOptions/headers dict, so nothing
# any client does to its own auth state can ever reach any other client,
# regardless of which one was created first, last, or "recycled."
def _fresh_auth_options() -> ClientOptions:
    return ClientOptions(auto_refresh_token=False, persist_session=False)

# Errors that mean "the connection died mid-flight", not "the query is bad" —
# safe to retry, since the underlying httpx pool opens a fresh connection on
# the next attempt (this is the standard fix for the long-lived HTTP/2 pool
# occasionally hitting a server/idle-timeout disconnect).
_TRANSIENT_ERRORS = (httpx.RemoteProtocolError, httpx.ConnectError, httpx.ReadError, httpx.WriteError)


def _client_is_service_role(client: Client) -> bool:
    """supabase-py's Client listens to its own gotrue auth events: any
    sign_in_with_password / sign_up / refresh_session made THROUGH a client
    fires SIGNED_IN/TOKEN_REFRESHED, and the client then swaps its own
    Authorization header from the service key to that USER's access token
    (Client._listen_to_auth_events). On the process-wide singleton that
    silently turned every later query — for every request — into a query
    run as whoever last logged in, so RLS filtered everything down to that
    one user's rows. Confirmed 2026-09-26: the admin business panel showed
    "Total usuarios: 1" (only the admin's own profile row visible). Also the
    most likely real cause of the 2026-09-19 "RLS errors despite correct
    key" incident that a redeploy "fixed". Login/register/refresh now use
    get_auth_session_client(); this check is the backstop."""
    try:
        expected = f"Bearer {settings.supabase_service_key}"
        return client.options.headers.get("Authorization", expected) == expected
    except Exception:
        return True


def _poison_session_mutating_methods(client: Client) -> None:
    """2026-12-08 (Quality Week audit, follow-up): the lock in get_supabase()
    below only serializes the check-recycle-return sequence itself — it
    cannot protect a request that already holds a reference to this exact
    client object from being affected if some OTHER code, somewhere,
    mutates THAT SAME OBJECT's auth state while the first request is still
    using it. "Audited clean today" is a probabilistic guarantee against a
    future regression, not a deterministic one — Diego: "no aceptes una
    solución que simplemente reduzca la probabilidad de error." This makes
    it structural instead.

    Full audit of gotrue==2.12.4's SyncGoTrueClient (every public method
    that can reach `supabase.Client._listen_to_auth_events`, which is the
    ONLY thing that ever writes `self.options.headers["Authorization"]` —
    triggered by exactly 3 event names: SIGNED_IN, TOKEN_REFRESHED,
    SIGNED_OUT, nothing else): grep for every `_notify_all_subscribers(...)`
    call site in gotrue/_sync/gotrue_client.py and trace which public
    method reaches it.
      - sign_in_anonymously, sign_up, sign_in_with_password,
        sign_in_with_id_token, verify_otp, exchange_code_for_session,
        initialize_from_url  -> fire SIGNED_IN
      - set_session, refresh_session (via _call_refresh_token)          -> fire TOKEN_REFRESHED
      - sign_out                                                        -> fires SIGNED_OUT
    Confirmed SAFE (no notify call reaches these, read directly from
    source): get_user (stateless when given an explicit jwt — builds a
    throwaway header dict per-call, never touches self.options), get_user_
    identities, get_session, get_claims, update_user (fires USER_UPDATED,
    not one of the 3 header-swapping events), sign_in_with_oauth,
    sign_in_with_sso, sign_in_with_otp, resend, reauthenticate,
    link_identity, unlink_identity, reset_password_for_email,
    reset_password_email, and the entire `client.auth.mfa` sub-API (fires
    MFA_CHALLENGE_VERIFIED, not one of the 3). `client.auth.admin.*`
    (GoTrueAdminAPI) is a structurally separate class that never calls
    _notify_all_subscribers/_save_session at all — confirmed by reading
    gotrue/_sync/gotrue_admin_api.py directly — so admin.sign_out(jwt,
    scope), admin.get_user_by_id, admin.list_users, etc. (already used
    elsewhere in this codebase on this same singleton) are untouched here.

    Poisoning THIS SPECIFIC INSTANCE at creation time means a future bug
    that calls one of the 9 dangerous methods on get_supabase()'s own
    return value crashes loudly, immediately, at that exact call site,
    instead of silently swapping this object's Authorization header out
    from under every other request concurrently holding the same
    reference. get_auth_session_client() and get_fresh_supabase() create
    their OWN independent Client instances (each with its OWN independent
    ClientOptions via _fresh_auth_options(), see that function's own
    docstring) and are never touched by this — only the shared singleton
    is poisoned, and a real login/refresh there is expected to work."""
    def _forbidden(name):
        def _raise(*_a, **_k):
            raise RuntimeError(
                f"{name}() must never be called on the shared Supabase singleton — "
                "it would swap this object's auth state for every concurrent request "
                "holding a reference to it. Use get_auth_session_client() instead."
            )
        return _raise

    for method_name in (
        "sign_in_anonymously", "sign_up", "sign_in_with_password", "sign_in_with_id_token",
        "verify_otp", "exchange_code_for_session", "initialize_from_url",
        "set_session", "refresh_session", "sign_out",
    ):
        setattr(client.auth, method_name, _forbidden(method_name))


def get_supabase() -> Client:
    global _client, _client_created_at
    with _client_lock:
        now = time.monotonic()
        if (_client is None or (now - _client_created_at) > _CLIENT_MAX_AGE_SECONDS
                or not _client_is_service_role(_client)):
            if _client is not None and not _client_is_service_role(_client):
                log.error("Supabase singleton was carrying a user session token — recycling it")
            _client = create_client(settings.supabase_url, settings.supabase_service_key, options=_fresh_auth_options())
            _poison_session_mutating_methods(_client)
            _client_created_at = now
        return _client


async def run_query_verified_nonempty(query_builder_factory, _max_attempts: int = 3):
    """Run a query; if it comes back empty, re-run once against an independent,
    freshly created client before trusting it (see get_fresh_supabase's docstring —
    an empty result through the singleton can be a real empty result OR a stale-
    pinned connection silently returning wrong data, and the two are indistinguishable
    without a second, independent read). Callers whose "genuinely empty" and "false
    empty" cases both fall back to a default (e.g. a fresh paper-trading account vs.
    a stale read of an existing one) should use this instead of run_query directly.

    query_builder_factory takes a Client and returns a query builder, so it can be
    invoked again against a different client instance on the fallback path."""
    res = await run_query(query_builder_factory(get_supabase()), _max_attempts)
    if res.data:
        return res
    return await run_query(query_builder_factory(get_fresh_supabase()), _max_attempts)


def get_auth_session_client() -> Client:
    """Throwaway client for gotrue calls that CREATE a user session
    (sign_up, sign_in_with_password, refresh_session). Never run those on
    get_supabase()'s singleton — see _client_is_service_role's docstring."""
    return create_client(settings.supabase_url, settings.supabase_service_key, options=_fresh_auth_options())


def get_fresh_supabase() -> Client:
    """Create a brand-new Supabase client, bypassing the process-wide singleton
    entirely. A read through the singleton that comes back suspiciously empty
    (e.g. a user who should have rows) is indistinguishable, from the caller's
    side, from the stale-pinned-connection issue described in get_supabase's
    docstring — recycling only bounds how long that can persist, it doesn't
    prevent it recurring. Call sites that need to double-check an empty result
    before treating it as real should re-query with this instead of _client."""
    return create_client(settings.supabase_url, settings.supabase_service_key, options=_fresh_auth_options())


async def run_query(query_builder, _max_attempts: int = 3):
    """Execute a synchronous Supabase query builder without blocking the event loop.
    Retries transient connection drops (server disconnected mid-request) — almost
    always the network dying while reading the response, not before the request was
    sent, so a retry recovers the vast majority of these. Known tradeoff: for a plain
    .insert() (not .upsert()), the rare case where the write actually committed on the
    server but the response was lost before we saw it would duplicate the row on
    retry. Left as-is because most inserts on this path are append-only logs (chat
    history, decisions, events) where an occasional duplicate is harmless, versus every
    read AND write on the platform currently hard-failing on any transient blip."""
    for attempt in range(_max_attempts):
        try:
            return await asyncio.to_thread(lambda: query_builder.execute())
        except _TRANSIENT_ERRORS as exc:
            if attempt + 1 == _max_attempts:
                raise
            log.warning("Supabase query transient error (attempt %d/%d): %s", attempt + 1, _max_attempts, exc)
            await asyncio.sleep(0.25 * (attempt + 1))


async def run_auth(fn, *args, **kwargs):
    """Execute a synchronous Supabase auth call without blocking the event loop."""
    return await asyncio.to_thread(lambda: fn(*args, **kwargs))


async def find_auth_user(db, *, email: str | None = None, user_id: str | None = None):
    """Look up a Supabase Auth user by email or id, scanning every page.

    `db.auth.admin.list_users()` called with no arguments does NOT return
    every user — GoTrue's admin API defaults to page=1/per_page=50, so a
    bare `list_users()` silently returns only the first 50 accounts ever
    created. Eight call sites across this codebase (password reset by
    email/SMS, notification dispatch, Duo/admin email lookups, the Google
    OAuth account-migration path) used to call it that way and then filter
    the result in Python — meaning every one of them silently failed to
    find any user created after the app's first ~50 signups, while still
    returning the generic "if that email exists..." success response.
    Confirmed live (2026-09-15): this is why "olvidé mi contraseña" email/
    SMS worked for early accounts but not others. Use this helper instead
    of calling list_users() directly anywhere a specific user needs to be
    found by email or id.

    A lookup by user_id alone doesn't need to page through anyone —
    GoTrue's admin API has a direct, indexed get_user_by_id. Without this
    fast path, send_email_notification() (called once per recipient in
    worker.py's weekly/monthly/annual bulk email jobs, potentially
    thousands of times per run) turned into a paginated full-user-list
    scan on every single email — a real perf/reliability regression caught
    in a 2026-09-16 follow-up review of the original pagination fix."""
    if user_id is not None and email is None:
        try:
            res = await asyncio.to_thread(lambda: db.auth.admin.get_user_by_id(user_id))
            return getattr(res, "user", None)
        except Exception:
            return None
    email_norm = email.lower() if email else None
    page, per_page = 1, 200
    while True:
        batch = await asyncio.to_thread(lambda p=page: db.auth.admin.list_users(page=p, per_page=per_page))
        if not batch:
            return None
        for u in batch:
            if user_id is not None and u.id == user_id:
                return u
            if email_norm is not None and (u.email or "").lower() == email_norm:
                return u
        if len(batch) < per_page:
            return None
        page += 1


async def fetch_all_auth_users(db) -> list:
    """Return every Supabase Auth user, paginated. worker.py has several
    bulk email jobs that build a `{user.id: user.email}` lookup dict via a
    bare `db.auth.admin.list_users()` — same default page=1/per_page=50
    limit as find_auth_user's docstring explains, meaning every one of
    these jobs (weekly summary, monthly report, annual scoreboard, and
    others) silently only ever emailed users among the first 50 ever
    created. Confirmed 2026-09-16, the same day as (but a separate gap
    from) the find_auth_user fix — these call sites build a bulk dict
    upfront rather than looking up one user, so they need every page
    fetched once, not find_auth_user's per-user short-circuit search."""
    page, per_page = 1, 200
    users: list = []
    while True:
        batch = await asyncio.to_thread(lambda p=page: db.auth.admin.list_users(page=p, per_page=per_page))
        if not batch:
            break
        users.extend(batch)
        if len(batch) < per_page:
            break
        page += 1
    return users
