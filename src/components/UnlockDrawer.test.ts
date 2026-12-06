// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, nextTick } from "vue";

vi.mock("../lib/api.ts", async (original) => {
  const actual = await original<typeof import("../lib/api.ts")>();
  return {
    ...actual,
    login: async (password: string) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      if (password !== "right") {
        throw new actual.PasswordRejected("Wrong password.");
      }
      return "session";
    },
  };
});

const flush = async () => {
  for (let i = 0; i < 5; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await nextTick();
  }
};

let unmount = () => {};

async function drawer() {
  vi.resetModules();
  sessionStorage.clear();
  const { default: UnlockDrawer } = await import("./UnlockDrawer.vue");
  const sign = (await import("./useSignIn.ts")).useSignIn();
  const { toast } = (await import("./useToast.ts")).useToast();
  const host = document.createElement("div");
  document.body.append(host);
  const app = createApp(UnlockDrawer);
  app.mount(host);
  unmount = () => app.unmount();
  return { host, sign, toast, isOpen: () => host.querySelector(".unlock-drawer")!.classList.contains("is-open") };
}

afterEach(() => {
  unmount();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

describe("UnlockDrawer", () => {
  it("unlocks with the password, says so, then carries on with what was clicked", async () => {
    const { host, sign, isOpen } = await drawer();
    const then = vi.fn();
    sign.requestUnlock({ reason: "publish", then });
    await nextTick();
    expect(isOpen()).toBe(true);
    expect(host.querySelector<HTMLInputElement>("#unlock-password")!.placeholder).toBe("Password");
    sign.password.value = "right";
    host.querySelector<HTMLButtonElement>(".unlock-go")!.click();
    await flush();
    expect(sign.asking.value).toBe(false);
    expect(host.querySelector(".unlock-go")!.classList.contains("is-unlocked")).toBe(true);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("On to publish");
    expect(then).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(then).toHaveBeenCalledOnce();
    expect(isOpen()).toBe(false);
  });

  it("a wrong password keeps it open and locked, with a friendly notice outside it", async () => {
    const { host, sign, toast, isOpen } = await drawer();
    sign.requestUnlock({ reason: "publish" });
    await nextTick();
    sign.password.value = "nope";
    host.querySelector<HTMLButtonElement>(".unlock-go")!.click();
    await flush();
    expect(isOpen()).toBe(true);
    expect(sign.asking.value).toBe(true);
    expect(toast.value).toMatchObject({ kind: "error", message: expect.stringContaining("didn't match") });
    expect(host.querySelector(".notice")).toBeNull();
    expect(host.querySelector(".lock-form")!.classList.contains("is-shaking")).toBe(true);
    expect(host.querySelector(".unlock-go")!.classList.contains("is-unlocked")).toBe(false);
  });

  it("closes by itself when the tab is unlocked somewhere else", async () => {
    const { sign, isOpen } = await drawer();
    sign.requestUnlock({ reason: "publish" });
    await nextTick();
    sign.signedIn("session");
    await flush();
    expect(isOpen()).toBe(false);
  });

  it("asking again for the same thing hides it; something else switches it", async () => {
    const { sign, isOpen } = await drawer();
    sign.requestUnlock({ reason: "publish" });
    await nextTick();
    sign.requestUnlock({ reason: "share this draft" });
    await nextTick();
    expect(isOpen()).toBe(true);
    expect(sign.unlockRequest.value?.reason).toBe("share this draft");
    sign.requestUnlock({ reason: "share this draft" });
    await nextTick();
    expect(isOpen()).toBe(false);
  });
});
