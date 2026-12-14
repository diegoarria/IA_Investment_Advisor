import { describe, expect, it, beforeEach } from "vitest";
import { currentDiagnosticIdentity } from "./radarCacheIdentity";
import { useAuthStore } from "./store";

describe("currentDiagnosticIdentity — Fase 13 P0 (seguridad multiusuario)", () => {
  beforeEach(() => {
    localStorage.clear();
    useAuthStore.setState({ userId: null, token: null, isAuthenticated: false, authRestoring: false });
  });

  it("returns a guest-prefixed identity when there is no logged-in user and restoration is settled", () => {
    const identity = currentDiagnosticIdentity();
    expect(identity).not.toBeNull();
    expect(identity!.startsWith("guest:")).toBe(true);
  });

  it("returns a guest-prefixed identity when nuvos_guest is explicitly set, even with a stale userId left over", () => {
    localStorage.setItem("nuvos_guest", "1");
    useAuthStore.setState({ userId: "leftover-user-id" });
    const identity = currentDiagnosticIdentity();
    expect(identity).not.toBeNull();
    expect(identity!.startsWith("guest:")).toBe(true);
  });

  it("returns a user-prefixed identity carrying the real userId once logged in", () => {
    useAuthStore.setState({ userId: "u-123", isAuthenticated: true });
    expect(currentDiagnosticIdentity()).toBe("user:u-123");
  });

  it("two different logged-in users resolve to two different identities", () => {
    useAuthStore.setState({ userId: "u-1" });
    const idA = currentDiagnosticIdentity();
    useAuthStore.setState({ userId: "u-2" });
    const idB = currentDiagnosticIdentity();
    expect(idA).not.toBe(idB);
  });

  it("never includes the auth token in the identity string", () => {
    useAuthStore.setState({ userId: "u-1", token: "super-secret-jwt-token" });
    const identity = currentDiagnosticIdentity();
    expect(identity).not.toContain("super-secret-jwt-token");
  });

  // Ronda 2 (auditoría de carreras, 2026-12-14) — requisito explícito:
  // "Verifica que guest nunca se utilice para cachear una respuesta
  // personalizada cuando existe una sesión autenticada cuya identidad
  // aún no se ha resuelto."
  describe("identidad no resuelta durante la restauración de sesión", () => {
    it("returns null (never 'guest:...') while authRestoring is true and no identity has settled", () => {
      useAuthStore.setState({ userId: null, authRestoring: true });
      expect(currentDiagnosticIdentity()).toBeNull();
    });

    it("returns the real user identity once authRestoring settles true→false with a userId", () => {
      useAuthStore.setState({ userId: null, authRestoring: true });
      expect(currentDiagnosticIdentity()).toBeNull();

      // Restoration finishes — the real session is confirmed.
      useAuthStore.setState({ userId: "u-123", authRestoring: false });
      expect(currentDiagnosticIdentity()).toBe("user:u-123");
    });

    it("an explicit guest flag resolves immediately even while authRestoring is true — a real guest chose this, nothing to restore", () => {
      localStorage.setItem("nuvos_guest", "1");
      useAuthStore.setState({ userId: null, authRestoring: true });
      const identity = currentDiagnosticIdentity();
      expect(identity).not.toBeNull();
      expect(identity!.startsWith("guest:")).toBe(true);
    });

    it("once authRestoring settles false with no userId and no guest flag, resolves to guest (a genuinely resolved state, not a race)", () => {
      useAuthStore.setState({ userId: null, authRestoring: false });
      const identity = currentDiagnosticIdentity();
      expect(identity).not.toBeNull();
      expect(identity!.startsWith("guest:")).toBe(true);
    });
  });
});
