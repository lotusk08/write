import { computed, ref } from "vue";
import { login } from "../lib/api.ts";
import { rememberSession, sessionToken } from "../lib/password.ts";

const password = ref("");
const session = ref(sessionToken());
const rejected = ref(0);

// The unlock section at the foot of the menu: open while this holds a request.
// `reason` finishes "Unlock to …"; `then` carries on with what was clicked.
export interface UnlockRequest {
  reason?: string;
  then?: () => void;
}
const unlockRequest = ref<UnlockRequest | null>(null);
// Asking again for the same thing hides the section: a second click on a
// locked feature puts it away, still locked.
const requestUnlock = (request: UnlockRequest = {}) => {
  unlockRequest.value = unlockRequest.value && unlockRequest.value.reason === request.reason ? null : request;
};
const closeUnlock = () => {
  unlockRequest.value = null;
};
const asking = computed(() => !session.value || rejected.value > 0);

const signedIn = (token: string) => {
  rememberSession(token);
  session.value = token;
  password.value = "";
  rejected.value = 0;
};

const signIn = async () => {
  if (asking.value) {
    signedIn(await login(password.value));
  }
};

// Locks the tab without counting as a rejected password.
const lock = () => {
  rejected.value = 0;
  password.value = "";
  session.value = "";
  rememberSession("");
};

const forget = () => {
  rejected.value += 1;
  password.value = "";
  session.value = "";
  rememberSession("");
};

export function useSignIn() {
  return { password, rejected, asking, signIn, signedIn, forget, lock, unlockRequest, requestUnlock, closeUnlock };
}
