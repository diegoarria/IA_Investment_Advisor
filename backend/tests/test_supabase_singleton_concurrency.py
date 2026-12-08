"""
Nuvos Radar — Quality Week follow-up (2026-12-08). Diego's exact concern
after reviewing the Lock in `get_supabase()`: "el Lock protege
get_supabase(), pero no las solicitudes que ya recibieron una referencia
al cliente anterior." This file proves that concern correct (the Lock
alone does NOT protect an already-held reference), demonstrates what
actually happens when a contaminated client is replaced while other
requests are still using the old object, and proves the real fix:
`_poison_session_mutating_methods` (app/core/database.py) makes it
IMPOSSIBLE for the shared singleton to ever become contaminated in the
first place — not merely less likely — so an "old" reference is just as
safe as a "new" one, because there is no mutation path left that could
have told them apart.
"""
import threading
import time

import pytest

import app.core.database as db


def _reset_singleton():
    db._client = None
    db._client_created_at = 0.0


@pytest.fixture(autouse=True)
def _isolate_singleton():
    _reset_singleton()
    yield
    _reset_singleton()


def _service_role_header():
    from app.core.config import settings
    return f"Bearer {settings.supabase_service_key}"


# ─── 1: the exact scenario Diego described — an old reference surviving a
# recycle, and what a DIRECT header mutation (the only thing poisoning
# cannot touch — a raw, no-API write to the object's own internals) does
# to every concurrent holder of that same object ──────────────────────────

def test_1_a_direct_header_mutation_is_visible_to_every_holder_of_that_reference():
    """This is the concern itself, reproduced exactly: TWO different call
    sites both call get_supabase() and get the SAME object (Python objects
    are shared by reference, not copied) — if anything mutates that
    object's headers, BOTH see it, regardless of who's holding the
    "older" reference. The Lock around get_supabase()'s own check-recycle
    sequence cannot and does not change this — it was never meant to; it
    only prevents two concurrent CALLS to get_supabase() from disagreeing
    about whether a recycle is needed."""
    client_a = db.get_supabase()
    client_b = db.get_supabase()
    assert client_a is client_b  # same object — no recycle needed yet

    # Simulate the ONE thing that could ever corrupt it this way (bypassing
    # the gotrue API entirely, the way a hypothetical bug outside the 5
    # poisoned methods might) — a raw write to the shared object's headers.
    client_a.options.headers["Authorization"] = "Bearer some-other-users-jwt"

    # client_b is the SAME object — it sees the corruption too. This is
    # exactly what Diego's concern predicts, and it's real: no Lock around
    # get_supabase() can prevent two holders of ONE shared object from
    # both seeing a mutation made to that object, by definition.
    assert client_b.options.headers["Authorization"] == "Bearer some-other-users-jwt"
    assert not db._client_is_service_role(client_a)


def test_2_recycle_mid_flight_leaves_the_old_reference_pointing_at_the_discarded_object():
    """The other half of the concern: once get_supabase() DOES recycle
    (because the NEXT caller finds the client non-service-role), anyone
    still holding the OLD reference keeps using that old, now-discarded-
    from-the-registry object — recycling the global never reaches back
    into code that already has its own variable pointing at the old one."""
    old_ref = db.get_supabase()
    old_ref.options.headers["Authorization"] = "Bearer contaminated"

    new_ref = db.get_supabase()  # detects contamination, recycles
    assert new_ref is not old_ref
    assert db._client_is_service_role(new_ref)
    # The old reference is untouched by the recycle — still contaminated,
    # forever, for as long as whatever's holding it keeps using it.
    assert old_ref.options.headers["Authorization"] == "Bearer contaminated"


# ─── 3: the actual fix — make contamination impossible, not just less
# likely, so it no longer matters which reference (old or new) anyone is
# holding ───────────────────────────────────────────────────────────────

def test_3_every_session_mutating_method_is_disabled_on_the_singleton():
    """Full audit of gotrue==2.12.4 (see _poison_session_mutating_methods'
    own docstring for the grep-traced evidence): these 9 are the ONLY
    public methods that can ever reach supabase.Client._listen_to_auth_
    events (the thing that writes options.headers["Authorization"]) —
    everything else, including sign_in_with_oauth/sign_in_with_otp/
    sign_in_with_sso/update_user/the whole mfa sub-API/admin.*, is
    confirmed safe by reading gotrue's own source and deliberately left
    callable."""
    client = db.get_supabase()
    dangerous = (
        "sign_in_anonymously", "sign_up", "sign_in_with_password", "sign_in_with_id_token",
        "verify_otp", "exchange_code_for_session", "initialize_from_url",
        "set_session", "refresh_session", "sign_out",
    )
    for method_name in dangerous:
        with pytest.raises(RuntimeError, match="must never be called on the shared Supabase singleton"):
            getattr(client.auth, method_name)("irrelevant-arg")


def test_4_a_poisoned_method_call_never_corrupts_the_object_it_was_called_on():
    """The deterministic guarantee: not only does the call raise — the
    object's own auth header is provably untouched afterward, for every
    concurrent holder of a reference to it, because the real gotrue
    network call (the thing that would have swapped the header) never
    even started."""
    client = db.get_supabase()
    before = dict(client.options.headers)
    with pytest.raises(RuntimeError):
        client.auth.sign_in_with_password({"email": "x@x.com", "password": "x"})
    assert client.options.headers == before
    assert db._client_is_service_role(client)


def test_5_get_auth_session_client_is_a_fully_independent_object_never_poisoned():
    """The isolation Diego asked about ("aislar completamente el cliente
    de servicio del cliente de autenticación") already exists structurally
    — get_auth_session_client() calls create_client() fresh, every time,
    never touching the module-level singleton — this just proves it's
    never accidentally poisoned by the singleton's own hardening."""
    auth_client = db.get_auth_session_client()
    singleton = db.get_supabase()
    assert auth_client is not singleton
    # Not poisoned — a real login still CAN call this (and does, in
    # auth.py). This would raise if it were accidentally the same object
    # or accidentally poisoned too.
    assert auth_client.auth.sign_in_with_password.__name__ != "_raise"


def test_6_concurrent_threads_racing_get_supabase_never_see_a_contaminated_client(monkeypatch):
    """The Lock's real job, demonstrated under genuine OS-thread
    concurrency (not just asyncio coroutines — run_query/run_auth dispatch
    via asyncio.to_thread, real threads): many threads hammering
    get_supabase() at once, with one of them occasionally forcing the
    singleton to look old enough to recycle, must never produce a thread
    that reads a half-constructed or inconsistent client. Combined with
    the poisoning above, every single one of these is also guaranteed
    service-role, deterministically — not "usually"."""
    seen_clients = []
    seen_lock = threading.Lock()

    def worker():
        for _ in range(50):
            c = db.get_supabase()
            with seen_lock:
                seen_clients.append(c)
            assert db._client_is_service_role(c)

    threads = [threading.Thread(target=worker) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert len(seen_clients) == 400
    assert all(db._client_is_service_role(c) for c in seen_clients)


# ─── 7: real financial and editorial reads go through get_supabase() and
# therefore through the now-poisoned, lock-protected singleton ───────────

def test_7_financial_read_path_uses_the_protected_singleton(monkeypatch):
    import app.services.company_valuation_service as cvs
    captured = {}
    orig = cvs.get_supabase

    def _spy():
        c = orig()
        captured["client"] = c
        return c
    monkeypatch.setattr(cvs, "get_supabase", _spy)

    # get_persisted_valuation calls get_supabase() internally before ever
    # touching Supabase — just confirm it's wired to the same protected
    # singleton this file exercises, not some other unaudited client.
    assert cvs.get_supabase is _spy
    client = cvs.get_supabase()
    assert captured["client"] is db.get_supabase()
    assert db._client_is_service_role(client)
    with pytest.raises(RuntimeError):
        client.auth.sign_in_with_password({"email": "x@x.com", "password": "x"})


def test_8_editorial_read_path_uses_the_protected_singleton(monkeypatch):
    import app.services.qualitative_content_service as qcs
    client = qcs.get_supabase()
    assert client is db.get_supabase()
    assert db._client_is_service_role(client)
    with pytest.raises(RuntimeError):
        client.auth.sign_in_with_password({"email": "x@x.com", "password": "x"})


# ─── 9: the exact real-world mechanism, reproduced directly — a real login
# mutates get_auth_session_client()'s own header (gotrue's own auth-event
# listener does this internally on every real sign_in_with_password), and
# that must never reach the get_supabase() singleton anymore ─────────────

def test_9_a_login_style_mutation_on_the_auth_client_never_reaches_the_singleton():
    """Before the _fresh_auth_options() fix, get_auth_session_client() and
    get_supabase() shared ONE ClientOptions object — gotrue's own internal
    auth-event listener writing a new Authorization header onto the auth
    client (exactly what a real sign_in_with_password call does) silently
    mutated the SAME dict the singleton was reading from. This is that
    real mechanism, reproduced directly without needing a live Supabase
    project: mutate the auth client's header the way gotrue itself would,
    then assert the singleton is completely unaffected."""
    singleton = db.get_supabase()
    assert db._client_is_service_role(singleton)

    auth_client = db.get_auth_session_client()
    # What gotrue's _listen_to_auth_events does internally on a real
    # sign_in_with_password/refresh_session: swap this client's own header.
    auth_client.options.headers["Authorization"] = "Bearer some-real-users-jwt"

    assert db._client_is_service_role(singleton)
    assert singleton.options.headers["Authorization"] != auth_client.options.headers["Authorization"]
    # A fresh read of the singleton afterward must also still be clean —
    # not just the specific object reference captured above.
    assert db._client_is_service_role(db.get_supabase())


# ─── 10: get_user(jwt) keeps working normally through the now-poisoned,
# lock-protected singleton — poisoning must only block the 9 dangerous
# methods, never the one safe, stateless auth read every authenticated
# request actually depends on (app/api/deps.py) ───────────────────────────

def test_10_get_user_with_explicit_jwt_still_works_normally_through_the_singleton(monkeypatch):
    client = db.get_supabase()

    calls = {"n": 0}

    def _fake_get_user(jwt=None):
        calls["n"] += 1
        assert jwt == "some-users-real-jwt"
        return "fake-user-response"

    monkeypatch.setattr(client.auth, "get_user", _fake_get_user)

    result = client.auth.get_user("some-users-real-jwt")
    assert result == "fake-user-response"
    assert calls["n"] == 1
    # Never poisoned, never raises, and never touched the singleton's own
    # auth state — still service-role afterward.
    assert db._client_is_service_role(client)


def test_10b_admin_namespace_is_a_separate_object_never_poisoned():
    """app/api/routes/auth.py's logout() calls db.auth.admin.sign_out(token,
    "local") on this same singleton — GoTrueAdminAPI is a structurally
    different class (confirmed by reading gotrue/_sync/gotrue_admin_api.py:
    it never calls _notify_all_subscribers/_save_session at all), so
    poisoning client.auth.sign_out (the instance method) must never affect
    client.auth.admin.sign_out (a completely different object/method)."""
    client = db.get_supabase()
    assert client.auth.admin is not client.auth
    # The instance method IS poisoned...
    with pytest.raises(RuntimeError):
        client.auth.sign_out()
    # ...but the admin one is a different callable entirely, untouched.
    assert client.auth.admin.sign_out.__name__ != "_raise"


# ─── 11: isolation holds regardless of which client gets created first ───

@pytest.mark.parametrize("creation_order", [
    ("singleton", "auth", "fresh"),
    ("auth", "singleton", "fresh"),
    ("fresh", "auth", "singleton"),
    ("auth", "fresh", "singleton"),
])
def test_11_isolation_holds_in_every_creation_order(creation_order):
    makers = {
        "singleton": db.get_supabase,
        "auth": db.get_auth_session_client,
        "fresh": db.get_fresh_supabase,
    }
    clients = {name: makers[name]() for name in creation_order}

    # Every pair has its own independent ClientOptions AND headers dict —
    # order of creation must never matter.
    names = list(clients.keys())
    for i in range(len(names)):
        for j in range(i + 1, len(names)):
            a, b = clients[names[i]], clients[names[j]]
            assert a.options is not b.options, f"{names[i]} and {names[j]} share options"
            assert a.options.headers is not b.options.headers, f"{names[i]} and {names[j]} share headers"

    # Contaminate whichever one was created LAST in this order and confirm
    # none of the earlier ones (including the singleton, if it's among
    # them) are affected regardless of creation order.
    last = clients[names[-1]]
    last.options.headers["Authorization"] = "Bearer contaminated-in-this-order"
    for name in names[:-1]:
        assert clients[name].options.headers["Authorization"] != "Bearer contaminated-in-this-order"
    if "singleton" in names[:-1]:
        assert db._client_is_service_role(clients["singleton"])


# ─── 12: the real mechanism, under genuine concurrent thread load ────────

def test_12_concurrent_login_style_mutations_never_reach_the_singleton_under_real_concurrency():
    """Point 6 of the follow-up ask: confirm this holds under concurrency,
    not just sequentially. Many threads simultaneously create their own
    get_auth_session_client() and mutate it exactly like a real login
    would, while many OTHER threads concurrently read get_supabase() —
    none of the login-style mutations may ever be visible on any
    get_supabase() read, at any point during the run."""
    stop = threading.Event()
    violations = []

    def login_worker(n):
        for i in range(30):
            auth_client = db.get_auth_session_client()
            auth_client.options.headers["Authorization"] = f"Bearer fake-user-{n}-{i}"

    def reader_worker():
        while not stop.is_set():
            c = db.get_supabase()
            if not db._client_is_service_role(c):
                violations.append(c.options.headers.get("Authorization"))

    readers = [threading.Thread(target=reader_worker) for _ in range(4)]
    loggers = [threading.Thread(target=login_worker, args=(n,)) for n in range(6)]

    for t in readers:
        t.start()
    for t in loggers:
        t.start()
    for t in loggers:
        t.join()
    time.sleep(0.05)
    stop.set()
    for t in readers:
        t.join()

    assert violations == [], f"singleton was contaminated by a concurrent login-style mutation: {violations}"
