// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/api.ts", () => ({ login: vi.fn() }));

// The sign-in state is shared module state, so each test loads a fresh copy.
async function fresh() {
  vi.resetModules();
  sessionStorage.clear();
  return (await import("./useSignIn.ts")).useSignIn();
}

describe("useSignIn", () => {
  beforeEach(() => sessionStorage.clear());

  it("locking asks again, without counting as a wrong password", async () => {
    const sign = await fresh();
    sign.signedIn("token");
    expect(sign.asking.value).toBe(false);
    sign.lock();
    expect(sign.asking.value).toBe(true);
    expect(sign.rejected.value).toBe(0);
    expect(sessionStorage.getItem("write:session")).toBeNull();
  });

  it("once signed in again, a refused session counts as before", async () => {
    const sign = await fresh();
    sign.lock();
    sign.signedIn("token");
    sign.forget();
    expect(sign.rejected.value).toBe(1);
    expect(sign.asking.value).toBe(true);
  });
});
