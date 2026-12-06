<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { HttpError, PasswordRejected } from "../lib/api.ts";
import { passkeysAvailable } from "../lib/passkey.ts";
import SignIn from "./SignIn.vue";
import { useSignIn } from "./useSignIn.ts";
import { useToast } from "./useToast.ts";

// The unlock section at the foot of the menu. A feature that needs the blog
// opens it with what it is for; once unlocked, that feature carries on.
const { password, asking, signIn, signedIn, unlockRequest, closeUnlock } = useSignIn();

const form = ref<InstanceType<typeof SignIn> | null>(null);
const { showToast, dismissToast, toast } = useToast();
// The notice this section put up, so unlocking clears that one and leaves any
// other (a failed export, say) for the writer to read.
let shown: typeof toast.value = null;
const problem = (message: string) => {
  showToast(message, "error");
  shown = toast.value;
};
// An error notice from here goes away once the tab is unlocked.
const clearProblem = () => {
  if (shown && toast.value === shown) {
    dismissToast();
  }
  shown = null;
};
const busy = ref(false);
const justUnlocked = ref(false);
const shaking = ref(false);
let closing = 0;
// What to carry on with once the "Unlocked" moment has played out.
let carryOn: (() => void) | undefined;

const NEEDS_TEXT = passkeysAvailable() ? "Type the password first, or use a passkey." : "Type the password first.";

const open = computed(() => unlockRequest.value !== null);
const said = ref("");
const reason = computed(() => unlockRequest.value?.reason);

watch(open, async (now) => {
  window.clearTimeout(closing);
  carryOn = undefined;
  justUnlocked.value = false;
  if (now) {
    await nextTick();
    form.value?.focus();
  }
});


// Announce every change, wherever it happened. Clearing first makes a repeat
// of the same words announce again.
watch(asking, async (now) => {
  // Unlocked somewhere else (a feature's own prompt): nothing left to do here.
  // Not while this section is unlocking, which says "Unlocked" and carries on.
  if (!now && unlockRequest.value && !busy.value && !justUnlocked.value) {
    closeUnlock();
  }
  said.value = "";
  await nextTick();
  // An unlock here says more ("Unlocked. On to publish.") and has said it.
  if (!justUnlocked.value) {
    said.value = now ? "Locked" : "Unlocked";
  }
});

onBeforeUnmount(() => {
  window.clearTimeout(closing);
  closeUnlock();
  // Closed mid-way through "Unlocked": still do what the writer asked for.
  const then = carryOn;
  carryOn = undefined;
  then?.();
});

const done = () => {
  const then = unlockRequest.value?.then;
  clearProblem();
  // Closed while the request was on its way: the unlocked features say enough.
  if (!unlockRequest.value) {
    return;
  }
  justUnlocked.value = true;
  said.value = reason.value ? `Unlocked. On to ${reason.value}.` : "Unlocked.";
  carryOn = then;
  closing = window.setTimeout(() => {
    carryOn = undefined;
    closeUnlock();
    then?.();
  }, then ? 650 : 900);
};

const unlock = async () => {
  if (busy.value) {
    return;
  }
  if (!password.value) {
    problem(NEEDS_TEXT);
    form.value?.focus();
    return;
  }
  busy.value = true;
  try {
    await signIn();
    done();
  } catch (cause) {
    if (cause instanceof PasswordRejected) {
      problem("That password didn't match. Give it another go.");
      password.value = "";
      shaking.value = true;
    } else {
      // The server's own words help (too many tries, for one); a browser's
      // "Failed to fetch" does not.
      problem(cause instanceof HttpError ? cause.message : "Couldn't reach the blog just now. Check your connection and try again.");
    }
    form.value?.focus();
  } finally {
    busy.value = false;
  }
};

const withPasskey = (token: string) => {
  signedIn(token);
  done();
};

const onKey = (event: KeyboardEvent) => {
  if (event.key === "Escape") {
    event.stopPropagation();
    closeUnlock();
  }
};
</script>

<template>
  <div :class="['unlock-drawer', { 'is-open': open }]" :inert="!open">
    <div class="unlock-body" role="region" :aria-label="reason ? `Unlock first to ${reason}` : 'Unlock first'" @keydown="onKey">
      <form :class="['lock-form', { 'is-shaking': shaking }]" @submit.prevent="unlock" @animationend="shaking = false">
        <SignIn
          id="unlock-password"
          ref="form"
          inline
          v-model="password"
          :disabled="busy || justUnlocked"
          @submit="unlock"
          @session="withPasskey"
          @error="problem"
        >
          <template #end>
            <button
              type="submit"
              :class="['btn primary unlock-go', { 'is-busy': busy, 'is-unlocked': justUnlocked }]"
              :disabled="busy || justUnlocked"
              :aria-label="justUnlocked ? 'Unlocked' : busy ? 'Unlocking' : 'Unlock'"
              :title="justUnlocked ? 'Unlocked' : 'Unlock'"
            >
              <!-- The shackle swings open on its left post once unlocked. -->
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
                <path class="unlock-shackle" d="M8 10.5V8a4 4 0 0 1 8 0v2.5" />
                <path d="M12 14.5v2" />
              </svg>
            </button>
          </template>
        </SignIn>
      </form>
    </div>
    <span class="sr-only" role="status">{{ said }}</span>
  </div>
</template>
